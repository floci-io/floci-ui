import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {GCP_DNS_NAME_PATTERN, GCP_DNS_ZONE_NAME_PATTERN, gcpDnsSchema} from '../cloud-spi/dnsSchema'
import {gcp, type GcpRuntimeClient} from '../gcp'
import {LEGACY_HEALTH, readFlociHealth} from '../service/flociHealth'
import type {
    CloudResource,
    CloudServiceAdapter,
    CloudServiceDescriptorOverride,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Cloud DNS managed zones (`/dns/v1/projects/{p}/managedZones`) through
 * Floci-GCP, verified against `floci/floci-gcp` latest on 2026-12-16:
 *
 *   POST   managedZones {name, dnsName, description, visibility} -> the zone, with its apex NS and SOA sets
 *   GET    managedZones, managedZones/{zone}/rrsets -> pages through nextPageToken
 *   DELETE managedZones/{zone} -> {}; 400 containerNotEmpty while it holds records beyond the apex NS and SOA
 *
 * `dnsName` carries its trailing dot and `description` is required (it may be
 * empty). Floci-GCP stores the records and answers no DNS queries. A build
 * before Cloud DNS (floci-gcp 0.14.0) does not list `clouddns` in its health
 * report, and its requests fall through to Cloud Storage, so the service is
 * shown as coming soon there.
 */

const HEALTH_TTL_MS = 5_000
const HEALTH_TIMEOUT_MS = 2_000
/** Bound on page hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
const ZONE_NAME = new RegExp(GCP_DNS_ZONE_NAME_PATTERN)
const DNS_NAME = new RegExp(GCP_DNS_NAME_PATTERN)
const VISIBILITIES = ['public', 'private'] as const

interface ManagedZone {
    id?: string
    name?: string
    dnsName?: string
    description?: string
    visibility?: string
    nameServers?: string[]
    creationTime?: string
    dnssecConfig?: {state?: string}
    labels?: Record<string, string>
}

interface ResourceRecordSet {
    name?: string
    type?: string
    ttl?: number
    rrdatas?: string[]
}

interface Page {
    nextPageToken?: string
    managedZones?: ManagedZone[]
    rrsets?: ResourceRecordSet[]
}

interface GcpHealth {
    services?: Record<string, unknown>
}

export class GcpCloudDnsAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'dns' as const
    private runtimeServes: {at: number; value: boolean} | null = null

    constructor(private readonly client: GcpRuntimeClient = gcp) {}

    async resolveDescriptorOverride(): Promise<CloudServiceDescriptorOverride> {
        if (await this.runtimeServesCloudDns()) return {}
        return {
            availability: 'coming_soon',
            reason: 'The Floci-GCP runtime does not expose Cloud DNS; it requires a floci-gcp build newer than 0.14.0.',
        }
    }

    schema(): ServiceSchema {
        return gcpDnsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const zones = await this.pages('managedZones', (page) => page.managedZones ?? [])
        const resources = zones.map(toResource)
        const search = query.search?.trim().toLowerCase()
        if (!search) return resources
        return resources.filter(
            (resource) =>
                resource.name.toLowerCase().includes(search) ||
                String(resource.metadata.dnsName ?? '').toLowerCase().includes(search),
        )
    }

    async get(id: string): Promise<CloudResource | null> {
        const zone = zoneNameOf(id)
        const record = await this.client.json<ManagedZone>(`${this.zonesPath()}/${encodeURIComponent(zone)}`, {}, {emptyOnNotFound: true})
        if (!record) return null
        const resource = toResource(record)
        const recordSets = await this.pages(`managedZones/${encodeURIComponent(zone)}/rrsets`, (page) => page.rrsets ?? [])
        resource.metadata.recordSets = recordSets.map((set) => ({
            name: set.name ?? null,
            type: set.type ?? null,
            ttl: set.ttl ?? null,
            rrdatas: set.rrdatas ?? [],
        }))
        resource.metadata.recordCount = recordSets.length
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const name = zoneNameOf(values.name)
        const dnsName = dnsNameOf(values.dnsName)
        const description = typeof values.description === 'string' ? values.description.trim() : ''
        const visibility = text(values.visibility) || 'public'
        if (!(VISIBILITIES as readonly string[]).includes(visibility)) {
            throw new ValidationError(`visibility must be one of ${VISIBILITIES.join(', ')}`)
        }

        const zone = await this.client.json<ManagedZone>(this.zonesPath(), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({name, dnsName, description, visibility}),
        })
        if (!zone?.name) throw new RuntimeError('Cloud DNS returned no managed zone')
        return toResource(zone)
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(`${this.zonesPath()}/${encodeURIComponent(zoneNameOf(id))}`, {method: 'DELETE'})
    }

    private zonesPath(): string {
        return `/dns/v1/projects/${encodeURIComponent(this.client.project)}/managedZones`
    }

    private async pages<T>(path: string, itemsOf: (page: Page) => T[]): Promise<T[]> {
        const items: T[] = []
        let token: string | undefined
        for (let hop = 0; ; hop += 1) {
            if (hop === MAX_PAGES) throw new RuntimeError(`Cloud DNS kept returning pages after ${MAX_PAGES}; refusing a partial list`)
            const params = token ? `?pageToken=${encodeURIComponent(token)}` : ''
            const page = await this.client.json<Page>(`/dns/v1/projects/${encodeURIComponent(this.client.project)}/${path}${params}`)
            items.push(...itemsOf(page ?? {}))
            token = page?.nextPageToken || undefined
            if (!token) return items
        }
    }

    private async runtimeServesCloudDns(): Promise<boolean> {
        if (this.runtimeServes && Date.now() - this.runtimeServes.at < HEALTH_TTL_MS) return this.runtimeServes.value

        let value = true
        try {
            const signal = AbortSignal.timeout(HEALTH_TIMEOUT_MS)
            const health = await readFlociHealth<GcpHealth>(async (path) => {
                const res = await this.client.fetch(path, {method: 'GET', signal}, {errorResponses: true})
                if (!res) throw new Error(`No response from ${path}`)
                return res
            }, LEGACY_HEALTH.gcp)
            if (health?.services && typeof health.services === 'object') value = (health.services as Record<string, unknown>).clouddns === 'running'
        } catch {
            // Reachability belongs to the shared runtime probe.
            value = true
        }
        this.runtimeServes = {at: Date.now(), value}
        return value
    }
}

function toResource(zone: ManagedZone): CloudResource {
    const name = zone.name ?? ''
    return {
        id: name,
        name,
        cloud: 'gcp',
        service: 'dns',
        type: 'managed-zone',
        region: null,
        createdAt: zone.creationTime ?? null,
        status: null,
        metadata: {
            zoneId: zone.id ?? null,
            dnsName: zone.dnsName ?? null,
            description: zone.description || null,
            visibility: zone.visibility ?? null,
            nameServers: zone.nameServers ?? [],
            dnssecState: zone.dnssecConfig?.state ?? null,
            labels: zone.labels ?? {},
        },
    }
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function zoneNameOf(value: unknown): string {
    const name = text(value)
    if (!ZONE_NAME.test(name)) {
        throw new ValidationError('A managed zone name is 1-63 lowercase letters, digits or hyphens, starting with a letter')
    }
    return name
}

/** Cloud DNS wants the trailing root dot; a name typed without it gets one. */
function dnsNameOf(value: unknown): string {
    const name = text(value).toLowerCase()
    if (!DNS_NAME.test(name) || name.length > 253) throw new ValidationError('dnsName must be a DNS name such as example.com.')
    return name.endsWith('.') ? name : `${name}.`
}

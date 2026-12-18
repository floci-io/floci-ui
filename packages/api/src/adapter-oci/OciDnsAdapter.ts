import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {OCI_DNS_ZONE_NAME_PATTERN, ROUTE53_ZONE_NAME_MAX_LENGTH, ociDnsSchema} from '../cloud-spi/dnsSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI DNS zones (`/20180115`) as `dns` resources, verified against
 * `floci/floci-oci` latest on 2026-12-16:
 *
 *   POST   /zones {name, zoneType, compartmentId} -> 201, ACTIVE at once; the trailing dot is dropped; 409 for a taken name
 *   GET    /zones?compartmentId= -> bare array of GLOBAL and PRIVATE summaries
 *   GET    /zones/{id}/records -> {items: [{domain, rtype, ttl, rdata, isProtected}]}, paged by opc-next-page
 *   DELETE /zones/{id} -> 204
 *
 * The console creates global primary zones; a private zone needs a view and is
 * listed, inspected and deleted like any other. Ids are zone OCIDs, because a
 * name alone means the global zone of that name.
 */

const API = '/20180115'
const ZONE_NAME = new RegExp(OCI_DNS_ZONE_NAME_PATTERN)
/** Bound on record pages, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

interface OciZone {
    id?: string
    name?: string
    scope?: string
    zoneType?: string
    lifecycleState?: string
    serial?: number
    version?: string
    viewId?: string | null
    compartmentId?: string
    timeCreated?: string
    isProtected?: boolean
    dnssecState?: string
    nameservers?: Array<{hostname?: string}>
    freeformTags?: Record<string, string>
}

interface OciRecord {
    domain?: string
    rtype?: string
    ttl?: number
    rdata?: string
    isProtected?: boolean
}

export class OciDnsAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'dns' as const
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'dns', 'DNS')
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociDnsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const zones = await this.client.listAll<OciZone>(`${API}/zones?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        const resources = zones.map((zone) => this.resource(zone))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const zoneId = zoneIdOf(id)
        const zone = await this.client.json<OciZone>(`${API}/zones/${encodeURIComponent(zoneId)}`, {}, {emptyOnNotFound: true})
        if (!zone) return null
        const resource = this.resource(zone)
        const records = await this.records(zoneId)
        resource.metadata.records = records.map((record) => ({
            domain: record.domain ?? null,
            rtype: record.rtype ?? null,
            ttl: record.ttl ?? null,
            rdata: record.rdata ?? null,
            isProtected: record.isProtected ?? false,
        }))
        resource.metadata.recordCount = records.length
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = zoneNameOf(input.values.name)
        const zone = await this.client.json<OciZone>(`${API}/zones`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({name, zoneType: 'PRIMARY', compartmentId: this.client.tenancyId}),
        })
        if (!zone?.id) throw new RuntimeError('OCI DNS returned no zone id')
        return this.resource(zone)
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(`${API}/zones/${encodeURIComponent(zoneIdOf(id))}`, {method: 'DELETE'})
    }

    /** Record reads answer `{items}`, not the bare array `listAll` reads. */
    private async records(zoneId: string): Promise<OciRecord[]> {
        const records: OciRecord[] = []
        const seen = new Set<string>()
        let page: string | null = null
        for (let hop = 0; hop < MAX_PAGES; hop += 1) {
            const query: string = page ? `?page=${encodeURIComponent(page)}` : ''
            const res = await this.client.fetch(`${API}/zones/${encodeURIComponent(zoneId)}/records${query}`)
            if (!res) break
            const body = (await res.json()) as {items?: OciRecord[]}
            records.push(...(body.items ?? []))
            if (page) seen.add(page)
            page = res.headers.get('opc-next-page')
            if (!page) return records
            if (seen.has(page)) throw new RuntimeError(`OCI DNS repeated the record page ${page}; refusing a partial list`)
        }
        if (page) throw new RuntimeError(`OCI DNS kept returning record pages after ${MAX_PAGES}; refusing a partial list`)
        return records
    }

    private resource(zone: OciZone): CloudResource {
        if (!zone.id) throw new RuntimeError('OCI DNS returned a zone without an id')
        return {
            id: zone.id,
            name: zone.name || zone.id,
            cloud: this.cloud,
            service: this.service,
            type: 'zone',
            region: this.client.region,
            createdAt: zone.timeCreated ?? null,
            status: zone.lifecycleState ?? null,
            metadata: {
                compartmentId: zone.compartmentId,
                scope: zone.scope ?? null,
                zoneType: zone.zoneType ?? null,
                serial: zone.serial ?? null,
                version: zone.version ?? null,
                viewId: zone.viewId ?? null,
                isProtected: zone.isProtected ?? false,
                dnssecState: zone.dnssecState ?? null,
                nameservers: (zone.nameservers ?? []).map((server) => server.hostname).filter((host): host is string => !!host),
                tags: zone.freeformTags ?? {},
            },
        }
    }
}

function zoneIdOf(value: unknown): string {
    if (typeof value !== 'string' || !value.startsWith('ocid1.dns-zone.')) {
        throw new ValidationError('A DNS zone OCID is required')
    }
    return value
}

function zoneNameOf(value: unknown): string {
    const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
    if (!ZONE_NAME.test(name) || name.length > ROUTE53_ZONE_NAME_MAX_LENGTH) {
        throw new ValidationError('Zone name must be a domain name such as example.com')
    }
    return name.endsWith('.') ? name.slice(0, -1) : name
}

import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {OCI_LB_SHAPES, ociLoadBalancingSchema} from '../cloud-spi/loadBalancingSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Load Balancer (`/20170115`) as `loadbalancing` resources, verified
 * against `floci/floci-oci` latest on 2026-12-16:
 *
 *   POST   /loadBalancers -> 204 with only `opc-work-request-id`; the work request names `loadBalancerId`
 *   GET    /loadBalancers?compartmentId= -> bare array; a deleted load balancer stays listed as DELETED
 *   GET    /loadBalancers/{id} -> listeners and backend sets (with their backends) as maps keyed by name
 *   GET    /loadBalancers/{id}/health, .../backendSets/{name}/health -> a status and the names per status
 *   DELETE /loadBalancers/{id} -> 204 with a work request
 *
 * DELETED load balancers are left out of the list and read as missing, the
 * way OCI NoSQL treats its deleted tables.
 */

const API = '/20170115'
const NAME_MAX_LENGTH = 255
const MIN_BANDWIDTH = 10
const MAX_BANDWIDTH = 8000
const FAILED_WORK = new Set(['FAILED', 'CANCELED'])

interface OciBackend {
    name?: string
    ipAddress?: string
    port?: number
    weight?: number
    drain?: boolean
    backup?: boolean
    offline?: boolean
}

interface OciBackendSet {
    name?: string
    policy?: string
    backends?: OciBackend[]
    healthChecker?: {protocol?: string; urlPath?: string; port?: number; returnCode?: number}
}

interface OciListener {
    name?: string
    defaultBackendSetName?: string
    port?: number
    protocol?: string
}

interface OciLoadBalancer {
    id?: string
    displayName?: string
    compartmentId?: string
    lifecycleState?: string
    shapeName?: string
    shapeDetails?: {minimumBandwidthInMbps?: number; maximumBandwidthInMbps?: number}
    ipAddresses?: Array<{ipAddress?: string; isPublic?: boolean}>
    isPrivate?: boolean
    subnetIds?: string[]
    timeCreated?: string
    listeners?: Record<string, OciListener>
    backendSets?: Record<string, OciBackendSet>
    freeformTags?: Record<string, string>
}

interface OciHealth {
    status?: string
    criticalStateBackendNames?: string[]
    warningStateBackendNames?: string[]
    unknownStateBackendNames?: string[]
}

export class OciLoadBalancerAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'loadbalancing' as const
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'loadbalancer', 'Load Balancer')
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociLoadBalancingSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const balancers = await this.client.listAll<OciLoadBalancer>(`${API}/loadBalancers?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        const resources = balancers.filter((balancer) => balancer.lifecycleState !== 'DELETED').map((balancer) => this.resource(balancer))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const path = this.path(id)
        const balancer = await this.client.json<OciLoadBalancer>(path, {}, {emptyOnNotFound: true})
        if (!balancer || balancer.lifecycleState === 'DELETED') return null
        const resource = this.resource(balancer)

        const sets = Object.values(balancer.backendSets ?? {})
        const [health, setHealths] = await Promise.all([
            this.client.json<OciHealth>(`${path}/health`, {}, {emptyOnNotFound: true}),
            Promise.all(sets.map((set) => set.name
                ? this.client.json<OciHealth>(`${path}/backendSets/${encodeURIComponent(set.name)}/health`, {}, {emptyOnNotFound: true})
                : Promise.resolve(null))),
        ])
        resource.metadata.health = health?.status ?? null
        resource.metadata.backendSets = sets.map((set, index) => ({
            name: set.name ?? null,
            policy: set.policy ?? null,
            health: setHealths[index]?.status ?? null,
            healthChecker: set.healthChecker ?? null,
            backends: (set.backends ?? []).map((backend) => ({
                name: backend.name ?? null,
                ipAddress: backend.ipAddress ?? null,
                port: backend.port ?? null,
                weight: backend.weight ?? null,
                health: backendHealth(backend.name, setHealths[index]),
                drain: backend.drain ?? false,
                backup: backend.backup ?? false,
                offline: backend.offline ?? false,
            })),
        }))
        resource.metadata.listeners = Object.values(balancer.listeners ?? {}).map((listener) => ({
            name: listener.name ?? null,
            protocol: listener.protocol ?? null,
            port: listener.port ?? null,
            defaultBackendSetName: listener.defaultBackendSetName ?? null,
        }))
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const displayName = text(values.name)
        if (!displayName || displayName.length > NAME_MAX_LENGTH) {
            throw new ValidationError(`name is required and at most ${NAME_MAX_LENGTH} characters`)
        }
        const subnetId = text(values.subnetId)
        if (!/^ocid1\.subnet\.\S+$/.test(subnetId)) throw new ValidationError('subnetId must be a subnet OCID')
        const shapeName = text(values.shapeName) || 'flexible'
        if (!(OCI_LB_SHAPES as readonly string[]).includes(shapeName)) {
            throw new ValidationError(`shapeName must be one of ${OCI_LB_SHAPES.join(', ')}`)
        }
        const visibility = text(values.visibility) || 'public'
        if (visibility !== 'public' && visibility !== 'private') throw new ValidationError('visibility must be public or private')

        const body: Record<string, unknown> = {
            compartmentId: this.client.tenancyId,
            displayName,
            shapeName,
            subnetIds: [subnetId],
            isPrivate: visibility === 'private',
        }
        if (shapeName === 'flexible') {
            body.shapeDetails = {minimumBandwidthInMbps: MIN_BANDWIDTH, maximumBandwidthInMbps: bandwidthOf(values.maximumBandwidthInMbps)}
        }

        const response = await this.client.fetch(`${API}/loadBalancers`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify(body),
        })
        const workId = response?.headers.get('opc-work-request-id')
        if (!workId) throw new RuntimeError('OCI Load Balancer create returned no work request id')
        const work = await this.client.json<{loadBalancerId?: string; lifecycleState?: string; message?: string}>(
            `${API}/loadBalancerWorkRequests/${encodeURIComponent(workId)}`,
        )
        if (work?.lifecycleState && FAILED_WORK.has(work.lifecycleState)) {
            throw new RuntimeError(`OCI Load Balancer create work request ${work.lifecycleState}: ${work.message ?? ''}`.trim())
        }
        if (!work?.loadBalancerId) throw new RuntimeError('OCI Load Balancer work request returned no load balancer id')
        const created = await this.get(work.loadBalancerId)
        if (!created) throw new RuntimeError('The created OCI load balancer could not be read')
        return created
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(this.path(id), {method: 'DELETE'})
    }

    private path(id: string): string {
        if (!id.startsWith('ocid1.loadbalancer.')) throw new ValidationError('A load balancer OCID is required')
        return `${API}/loadBalancers/${encodeURIComponent(id)}`
    }

    private resource(balancer: OciLoadBalancer): CloudResource {
        if (!balancer.id) throw new RuntimeError('OCI Load Balancer returned a load balancer without an id')
        const ip = balancer.ipAddresses?.[0]
        return {
            id: balancer.id,
            name: balancer.displayName || balancer.id,
            cloud: this.cloud,
            service: this.service,
            type: 'load-balancer',
            region: this.client.region,
            createdAt: balancer.timeCreated ?? null,
            status: balancer.lifecycleState ?? null,
            metadata: {
                compartmentId: balancer.compartmentId,
                shapeName: balancer.shapeName ?? null,
                shapeDetails: balancer.shapeDetails ?? null,
                ipAddress: ip?.ipAddress ?? null,
                ipAddresses: balancer.ipAddresses ?? [],
                visibility: balancer.isPrivate ? 'private' : 'public',
                subnetIds: balancer.subnetIds ?? [],
                listenerCount: Object.keys(balancer.listeners ?? {}).length,
                backendSetCount: Object.keys(balancer.backendSets ?? {}).length,
                tags: balancer.freeformTags ?? {},
            },
        }
    }
}

/** A backend set's health names the backends that are not OK; the rest are. */
function backendHealth(name: string | undefined, health: OciHealth | null | undefined): string | null {
    if (!name || !health) return null
    if (health.criticalStateBackendNames?.includes(name)) return 'CRITICAL'
    if (health.warningStateBackendNames?.includes(name)) return 'WARNING'
    if (health.unknownStateBackendNames?.includes(name)) return 'UNKNOWN'
    return 'OK'
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function bandwidthOf(value: unknown): number {
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return 100
    const raw = typeof value === 'number' ? String(value) : text(value)
    const bandwidth = Number(raw)
    if (!/^[0-9]+$/.test(raw) || bandwidth < MIN_BANDWIDTH || bandwidth > MAX_BANDWIDTH) {
        throw new ValidationError(`maximumBandwidthInMbps must be a whole number from ${MIN_BANDWIDTH} to ${MAX_BANDWIDTH}`)
    }
    return bandwidth
}

import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {ociComputeSchema} from '../cloud-spi/computeSchema'
import type {CloudResource, CloudServiceAdapter, CloudServiceDescriptorOverride, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'
import {LEGACY_HEALTH, readFlociHealth} from '../service/flociHealth'

const API = '/20160918'
interface Instance {id?: string; displayName?: string; compartmentId?: string; availabilityDomain?: string; lifecycleState?: string; lifecycleDetails?: string; shape?: string; shapeConfig?: unknown; timeCreated?: string; sourceDetails?: {sourceType?: string; imageId?: string}}
interface Vnic {id?: string; subnetId?: string; privateIp?: string; publicIp?: string; isPrimary?: boolean; displayName?: string}

export class OciComputeAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'compute' as const
    private support: {at: number; available: boolean} | null = null
    constructor(private readonly client: OciRuntimeClient = oci) {}
    schema(): ServiceSchema { return ociComputeSchema() }
    async resolveDescriptorOverride(): Promise<CloudServiceDescriptorOverride> {
        if (!this.support || Date.now() - this.support.at > 5000) {
            let available = true
            try {
                const health = await readFlociHealth<{services?: Record<string, unknown>}>(async path => {
                    const response = await this.client.fetch(path, {signal: AbortSignal.timeout(2000)}, {allowErrorStatus: true})
                    if (!response) throw new RuntimeError('OCI returned no health response')
                    return response
                }, LEGACY_HEALTH.oci)
                if (health?.services) available = 'compute' in health.services
            } catch { /* Reachability is reported by the shared runtime probe. */ }
            this.support = {at: Date.now(), available}
        }
        return this.support.available ? {} : {availability: 'coming_soon', reason: 'This Floci-OCI runtime does not expose Compute. Upgrade to a build with Compute support, such as floci-oci:nightly; 0.8.0 does not serve it.'}
    }
    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const instances = await this.client.listAll<Instance>(`${API}/instances?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        const search = query.search?.trim().toLowerCase()
        return instances.filter(instance => instance.lifecycleState !== 'TERMINATED').map(instance => this.resource(instance)).filter(row => !search || row.name.toLowerCase().includes(search))
    }
    async get(id: string): Promise<CloudResource | null> {
        const instance = await this.client.json<Instance>(this.path(id), {}, {emptyOnNotFound: true})
        if (!instance || instance.lifecycleState === 'TERMINATED') return null
        const resource = this.resource(instance)
        const attachments = await this.client.listAll<{vnicId?: string; lifecycleState?: string}>(`${API}/vnicAttachments?compartmentId=${encodeURIComponent(instance.compartmentId ?? this.client.tenancyId)}&instanceId=${encodeURIComponent(id)}`)
        const vnics = await Promise.all(attachments.filter(attachment => attachment.vnicId && attachment.lifecycleState !== 'DETACHED').map(attachment => this.client.json<Vnic>(`${API}/vnics/${encodeURIComponent(attachment.vnicId!)}`, {}, {emptyOnNotFound: true})))
        resource.metadata.vnics = vnics.filter((vnic): vnic is Vnic => vnic !== null)
        resource.metadata.privateIp = vnics.find(vnic => vnic?.isPrimary)?.privateIp ?? vnics.find(vnic => vnic)?.privateIp
        return resource
    }
    async create(input: CreateResourceInput): Promise<CloudResource> {
        const displayName = required(input.values.name, 'name')
        const shape = required(input.values.shape, 'shape')
        const subnetId = required(input.values.subnetId, 'subnetId')
        const imageId = required(input.values.imageId, 'imageId')
        if (!subnetId.startsWith('ocid1.subnet.') || !imageId.startsWith('ocid1.image.')) throw new ValidationError('A subnet OCID and image OCID are required')
        let availabilityDomain = typeof input.values.availabilityDomain === 'string' ? input.values.availabilityDomain.trim() : ''
        if (!availabilityDomain) {
            const domains = await this.client.listAll<{name?: string}>(`${API}/availabilityDomains?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
            availabilityDomain = domains[0]?.name ?? ''
            if (!availabilityDomain) throw new RuntimeError('OCI returned no availability domain')
        }
        const instance = await this.client.json<Instance>(`${API}/instances`, {
            method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({compartmentId: this.client.tenancyId, displayName, shape, availabilityDomain,
                shapeConfig: shapeConfig(input.values),
                sourceDetails: {sourceType: 'image', imageId}, createVnicDetails: {subnetId, assignPublicIp: false}}),
        })
        if (!instance?.id) throw new RuntimeError('OCI launch returned no instance id')
        return this.resource(instance)
    }
    async delete(id: string): Promise<void> { await this.client.fetch(this.path(id), {method: 'DELETE'}) }
    async start(id: string): Promise<void> { await this.action(id, 'START') }
    async stop(id: string, force = false): Promise<void> { await this.action(id, force ? 'STOP' : 'SOFTSTOP') }
    async reboot(id: string): Promise<void> { await this.action(id, 'SOFTRESET') }
    private async action(id: string, action: string): Promise<void> {
        await this.client.fetch(`${this.path(id)}?action=${action}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})
    }
    private path(id: string): string {
        if (!id.startsWith('ocid1.instance.')) throw new ValidationError('An instance OCID is required')
        return `${API}/instances/${encodeURIComponent(id)}`
    }
    private resource(instance: Instance): CloudResource {
        if (!instance.id) throw new RuntimeError('OCI returned an instance without an id')
        const stable = instance.lifecycleState === 'RUNNING' || instance.lifecycleState === 'STOPPED'
        return {id: instance.id, name: instance.displayName || instance.id, cloud: this.cloud, service: this.service, type: 'instance',
            region: this.client.region, createdAt: instance.timeCreated ?? null, status: instance.lifecycleState ?? null,
            instanceClass: instance.shape,
            ...(!stable ? {unavailableActions: {start: 'Wait for the instance to finish changing state.', stop: 'Wait for the instance to finish changing state.', reboot: 'Wait for the instance to finish changing state.'}} : {}),
            metadata: {compartmentId: instance.compartmentId, availabilityDomain: instance.availabilityDomain, shape: instance.shape, shapeConfig: instance.shapeConfig, imageId: instance.sourceDetails?.imageId, lifecycleDetails: instance.lifecycleDetails}}
    }
}
function required(value: unknown, name: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${name} is required`)
    return value.trim()
}
function positive(value: unknown): number {
    const number = Number(value === undefined || value === '' ? 1 : value)
    if (!Number.isFinite(number) || number <= 0) throw new ValidationError('OCPUs and memory must be positive numbers')
    return number
}

function shapeConfig(values: Record<string, unknown>): {ocpus?: number; memoryInGBs?: number} | undefined {
    const provided = (value: unknown) => value !== undefined && !(typeof value === 'string' && value.trim() === '')
    if (!provided(values.ocpus) && !provided(values.memoryInGBs)) return undefined
    return {...(provided(values.ocpus) ? {ocpus: positive(values.ocpus)} : {}), ...(provided(values.memoryInGBs) ? {memoryInGBs: positive(values.memoryInGBs)} : {})}
}

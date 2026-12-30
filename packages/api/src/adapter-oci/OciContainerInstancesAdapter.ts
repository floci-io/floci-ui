import {OciServiceAvailability} from './OciServiceAvailability'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    DEFAULT_PAGE_LIMIT,
    MAX_PAGE_LIMIT,
    type ChildCollection,
    type ChildItem,
    type CollectionPage,
    type DocumentStoreAdapter,
    type PageQuery,
} from '../cloud-spi/childCollections'
import {OCI_CONTAINER_INSTANCE_SHAPES, ociContainersSchema} from '../cloud-spi/containersSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Container Instances (`/20210415`) as `containers` resources, verified
 * against `floci/floci-oci` 0.9.1 on 2026-12-29 with real Docker containers:
 *
 *   POST /containerInstances -> 200 with the instance in CREATING and an `opc-work-request-id`
 *   GET  /containerInstances?compartmentId= -> {items}; a deleted instance stays listed as DELETED
 *   GET  /containerInstances/{id} -> containers as {containerId, displayName}, vnics as {vnicId}
 *   GET  /containers?compartmentId=&containerInstanceId= -> {items} with image, state, exit code
 *   POST /containerInstances/{id}/actions/{start|stop|restart} -> 202 with a work request; 409 IncorrectState
 *   POST /containers/{id}/actions/retrieveLogs -> text/plain, stdout and stderr
 *   DELETE /containerInstances/{id} -> 202; the instance becomes DELETING, then DELETED
 *
 * Writes return before Docker has finished, so the row reports the state the
 * runtime holds now (CREATING, UPDATING, DELETING) and the console refreshes it.
 * An instance is a row of type `instance`, its containers are the child
 * collections and a container's log lines are the items.
 */

const API = '/20210415'
const VNIC_API = '/20160918'
const NAME_MAX_LENGTH = 255
const LOG_LINES = 1000
/** The states a power verb is refused in, so the console disables the control instead of offering a 409. */
const STABLE = new Set(['ACTIVE', 'INACTIVE', 'FAILED'])

interface OciContainerInstance {
    id?: string
    displayName?: string
    compartmentId?: string
    availabilityDomain?: string
    faultDomain?: string
    lifecycleState?: string
    lifecycleDetails?: string
    shape?: string
    shapeConfig?: {ocpus?: number; memoryInGBs?: number; processorDescription?: string; networkingBandwidthInGbps?: number}
    containerCount?: number
    volumeCount?: number
    containerRestartPolicy?: string
    gracefulShutdownTimeoutInSeconds?: number
    timeCreated?: string
    containers?: Array<{containerId?: string; displayName?: string}>
    vnics?: Array<{vnicId?: string}>
    freeformTags?: Record<string, string>
}

interface OciContainer {
    id?: string
    displayName?: string
    containerInstanceId?: string
    lifecycleState?: string
    lifecycleDetails?: string
    imageUrl?: string
    exitCode?: number
    containerRestartAttemptCount?: number
    timeCreated?: string
    timeTerminated?: string
}

interface OciVnic {
    subnetId?: string
    privateIp?: string
    publicIp?: string
}

interface OciCollection<T> {
    items?: T[]
}

export class OciContainerInstancesAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'containers' as const
    readonly documents: DocumentStoreAdapter
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'containerinstances', 'Container Instances')
        this.documents = new OciContainerStore(client)
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociContainersSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const instances = await listPages<OciContainerInstance>(
            this.client,
            `${API}/containerInstances?compartmentId=${encodeURIComponent(this.client.tenancyId)}`,
        )
        const resources = instances.filter(isLive).map((instance) => this.resource(instance))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const instance = await this.client.json<OciContainerInstance>(this.path(id), {}, {emptyOnNotFound: true})
        if (!instance || !isLive(instance)) return null
        const resource = this.resource(instance)
        const [containers, vnic] = await Promise.all([
            this.documents.listCollections(id, {limit: MAX_PAGE_LIMIT}).catch(() => null),
            instance.vnics?.[0]?.vnicId
                ? this.client.json<OciVnic>(`${VNIC_API}/vnics/${encodeURIComponent(instance.vnics[0].vnicId)}`, {}, {emptyOnNotFound: true})
                : Promise.resolve(null),
        ])
        resource.metadata.containers = containers?.items.map((container) => ({id: container.id, name: container.name, ...container.metadata})) ?? []
        if (!containers) resource.metadata.containersUnavailable = true
        resource.metadata.privateIp = vnic?.privateIp ?? null
        resource.metadata.publicIp = vnic?.publicIp ?? null
        resource.metadata.subnetId = vnic?.subnetId ?? null
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const displayName = text(values.name)
        if (!displayName || displayName.length > NAME_MAX_LENGTH) {
            throw new ValidationError(`name is required and at most ${NAME_MAX_LENGTH} characters`)
        }
        const image = text(values.image)
        if (!image || /\s/.test(image)) throw new ValidationError('image is required and cannot contain spaces')
        const subnetId = text(values.subnetId)
        if (!/^ocid1\.subnet\.\S+$/.test(subnetId)) throw new ValidationError('subnetId must be a subnet OCID')
        const shape = text(values.shape) || OCI_CONTAINER_INSTANCE_SHAPES[0]
        if (!(OCI_CONTAINER_INSTANCE_SHAPES as readonly string[]).includes(shape)) {
            throw new ValidationError(`shape must be one of ${OCI_CONTAINER_INSTANCE_SHAPES.join(', ')}`)
        }
        const ocpus = positive(values.ocpus, 'ocpus', 1)
        const memoryInGBs = positive(values.memoryInGBs, 'memoryInGBs', undefined)
        const availabilityDomain = text(values.availabilityDomain) || await this.firstAvailabilityDomain()

        const instance = await this.client.json<OciContainerInstance>(`${API}/containerInstances`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                compartmentId: this.client.tenancyId,
                availabilityDomain,
                displayName,
                shape,
                shapeConfig: {ocpus, ...(memoryInGBs !== undefined ? {memoryInGBs} : {})},
                containers: [{imageUrl: image}],
                vnics: [{subnetId}],
            }),
        })
        if (!instance?.id) throw new RuntimeError('OCI Container Instances returned no instance id')
        return this.resource(instance)
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(this.path(id), {method: 'DELETE'})
    }

    async start(id: string): Promise<void> { await this.action(id, 'start') }
    async stop(id: string): Promise<void> { await this.action(id, 'stop') }
    async reboot(id: string): Promise<void> { await this.action(id, 'restart') }

    async health(): Promise<void> {
        await this.client.fetch(`${API}/containerInstances?compartmentId=${encodeURIComponent(this.client.tenancyId)}&limit=1`)
    }

    private async action(id: string, action: 'start' | 'stop' | 'restart'): Promise<void> {
        await this.client.fetch(`${this.path(id)}/actions/${action}`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: '{}',
        })
    }

    private async firstAvailabilityDomain(): Promise<string> {
        const domains = await this.client.listAll<{name?: string}>(`${VNIC_API}/availabilityDomains?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        const name = domains[0]?.name
        if (!name) throw new RuntimeError('OCI returned no availability domain')
        return name
    }

    private path(id: string): string {
        if (!id.startsWith('ocid1.computecontainerinstance.')) throw new ValidationError('A container instance OCID is required')
        return `${API}/containerInstances/${encodeURIComponent(id)}`
    }

    private resource(instance: OciContainerInstance): CloudResource {
        if (!instance.id) throw new RuntimeError('OCI Container Instances returned an instance without an id')
        const state = instance.lifecycleState ?? null
        const wait = 'Wait for the container instance to finish changing state.'
        const unavailable: Record<string, string> = {}
        if (state !== 'INACTIVE') unavailable.start = STABLE.has(state ?? '') ? 'The container instance is not stopped.' : wait
        if (state !== 'ACTIVE') {
            unavailable.stop = STABLE.has(state ?? '') ? 'The container instance is not running.' : wait
            unavailable.reboot = unavailable.stop
        }
        return {
            id: instance.id,
            name: instance.displayName || instance.id,
            cloud: this.cloud,
            service: this.service,
            type: 'instance',
            region: this.client.region,
            createdAt: instance.timeCreated ?? null,
            status: state,
            instanceClass: instance.shape,
            ...(Object.keys(unavailable).length > 0 ? {unavailableActions: unavailable} : {}),
            metadata: {
                compartmentId: instance.compartmentId,
                availabilityDomain: instance.availabilityDomain ?? null,
                faultDomain: instance.faultDomain ?? null,
                shape: instance.shape ?? null,
                shapeConfig: instance.shapeConfig ?? null,
                containerCount: instance.containerCount ?? instance.containers?.length ?? 0,
                volumeCount: instance.volumeCount ?? 0,
                containerRestartPolicy: instance.containerRestartPolicy ?? null,
                gracefulShutdownTimeoutInSeconds: instance.gracefulShutdownTimeoutInSeconds ?? null,
                lifecycleDetails: instance.lifecycleDetails ?? null,
                tags: instance.freeformTags ?? {},
            },
        }
    }
}

/**
 * The containers of one instance as collections and each container's log as its
 * items, one line per item, the last `LOG_LINES` of it.
 */
class OciContainerStore implements DocumentStoreAdapter {
    constructor(private readonly client: OciRuntimeClient) {}

    async listCollections(instanceId: string, page: PageQuery = {}): Promise<CollectionPage<ChildCollection>> {
        const limit = Math.min(Math.max(page.limit ?? DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT)
        const path = `${API}/containers?compartmentId=${encodeURIComponent(this.client.tenancyId)}`
            + `&containerInstanceId=${encodeURIComponent(instanceId)}&limit=${limit}`
            + (page.cursor ? `&page=${encodeURIComponent(page.cursor)}` : '')
        const res = await this.client.fetch(path, {signal: page.signal})
        const body = (await res?.json()) as OciCollection<OciContainer> | undefined
        return {
            items: (body?.items ?? []).map((container) => this.collection(instanceId, container)),
            nextCursor: res?.headers.get('opc-next-page') ?? null,
        }
    }

    async listItems(instanceId: string, containerId: string, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        if (!containerId.startsWith('ocid1.computecontainer.')) throw new ValidationError('A container OCID is required')
        const container = await this.client.json<OciContainer>(`${API}/containers/${encodeURIComponent(containerId)}`, {signal: page.signal}, {emptyOnNotFound: true})
        if (!container || container.containerInstanceId !== instanceId) throw new NotFoundError('That container is not in this container instance')
        const res = await this.client.fetch(`${API}/containers/${encodeURIComponent(containerId)}/actions/retrieveLogs`, {method: 'POST', signal: page.signal})
        const lines = ((await res?.text()) ?? '').split('\n')
        if (lines.at(-1) === '') lines.pop()
        const first = Math.max(lines.length - LOG_LINES, 0)
        return {
            items: lines.slice(first).map((line, index) => ({
                id: String(first + index),
                collectionId: containerId,
                timestamp: null,
                body: {message: line},
                metadata: {},
            })),
            nextCursor: null,
        }
    }

    private collection(instanceId: string, container: OciContainer): ChildCollection {
        if (!container.id) throw new RuntimeError('OCI Container Instances returned a container without an id')
        return {
            id: container.id,
            name: container.displayName || container.id,
            parentId: instanceId,
            createdAt: container.timeCreated ?? null,
            metadata: {
                image: container.imageUrl ?? null,
                state: container.lifecycleState ?? null,
                lifecycleDetails: container.lifecycleDetails ?? null,
                exitCode: container.exitCode ?? null,
                restartAttemptCount: container.containerRestartAttemptCount ?? null,
                timeTerminated: container.timeTerminated ?? null,
            },
        }
    }
}

/** An `{items}` collection paged with `opc-next-page`, which `OciRuntimeClient.listAll` does not read. */
async function listPages<T>(client: OciRuntimeClient, path: string): Promise<T[]> {
    const items: T[] = []
    const seen = new Set<string>()
    let page: string | null = null
    do {
        const res = await client.fetch(page ? `${path}&page=${encodeURIComponent(page)}` : path)
        if (!res) break
        items.push(...(((await res.json()) as OciCollection<T>).items ?? []))
        if (page) seen.add(page)
        page = res.headers.get('opc-next-page')
    } while (page && !seen.has(page))
    return items
}

function isLive(instance: OciContainerInstance): boolean {
    return instance.lifecycleState !== 'DELETED'
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function positive(value: unknown, name: string, fallback: number | undefined): number | undefined {
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return fallback
    const number = typeof value === 'number' ? value : Number(String(value).trim())
    if (!Number.isFinite(number) || number <= 0) throw new ValidationError(`${name} must be a positive number`)
    return number
}

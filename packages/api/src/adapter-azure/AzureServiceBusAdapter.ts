import {azure, azureLocation, azureSubscriptionId, type AzureRuntimeClient} from '../azure'
import {ConflictError, NotFoundError, NotImplementedByRuntimeError, RuntimeError, RuntimeUnavailableError, ValidationError} from '../cloud-spi/errors'
import {azureServiceBusSchema} from '../cloud-spi/servicebusSchema'
import {LegacyServiceBusAdapter} from './LegacyServiceBusAdapter'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

const VERSION = '2024-01-01'
const createLocks = new Map<string, Promise<unknown>>()

function withCreateLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const run = (createLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(action)
    const tracked = run.then(() => undefined, () => undefined)
    createLocks.set(key, tracked)
    void tracked.then(() => { if (createLocks.get(key) === tracked) createLocks.delete(key) })
    return run
}

function armUnavailable(error: unknown): boolean {
    return error instanceof NotFoundError || error instanceof NotImplementedByRuntimeError
}

function collectionUnavailable(error: unknown): error is Error {
    return armUnavailable(error) || error instanceof RuntimeError || error instanceof RuntimeUnavailableError
}

function discoveryLimiter() {
    let active = 0
    const waiting: (() => void)[] = []
    return async <T>(action: () => Promise<T>): Promise<T> => {
        if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve))
        else active++
        try { return await action() }
        finally {
            const next = waiting.shift()
            if (next) next()
            else active--
        }
    }
}

interface ArmResource {
    id: string
    name: string
    location?: string
    sku?: {name?: string}
    properties?: Record<string, unknown>
    tags?: Record<string, string>
}

function required(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function parseId(id: string, lengths: number[]): string[] {
    const parts = id.split('/')
    if (!lengths.includes(parts.length) || parts.some(part => !part || part === '.' || part === '..')) {
        throw new ValidationError('Invalid resource id')
    }
    return parts
}

export class AzureServiceBusAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'messaging' as const
    private readonly legacy: LegacyServiceBusAdapter
    constructor(private readonly client: AzureRuntimeClient = azure) { this.legacy = new LegacyServiceBusAdapter(client) }
    schema(): ServiceSchema { return azureServiceBusSchema() }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const namespaces = await this.armNamespaces(subscription)
        const limited = discoveryLimiter()
        const children = (parent: CloudResource, record: ArmResource, collection: string) =>
            limited(() => this.readChildren(parent, record, collection))
        const groups = await Promise.all(namespaces.map(async namespace => {
            const parent = this.resource(namespace)
            const [queues, topics] = await Promise.all([
                children(parent, namespace, 'queues'), children(parent, namespace, 'topics'),
            ])
            const topicGroups = await Promise.all(topics.map(async topic => {
                const resource = this.resource(topic)
                const subscriptions = await children(resource, topic, 'subscriptions')
                return [resource, ...subscriptions.map(record => this.resource(record))]
            }))
            return [parent, ...queues.map(record => this.resource(record)), ...topicGroups.flat()]
        }))
        const resources = groups.flat()
        const legacy = await this.legacy.list()
        const managedNames = legacy.length ? await this.armNamespaceNames(subscription, namespaces) : new Set<string>()
        for (const resource of legacy) {
            if (!managedNames.has(resource.name.toLowerCase())) {
                resource.metadata.managementPlane = 'legacy'
                resource.metadata.childrenUnavailableReason = 'This namespace was created through the legacy API and is not an ARM resource. Child management requires an ARM namespace.'
                resources.push(resource)
            }
        }
        const search = query.search?.trim().toLowerCase()
        return resources.filter(resource => !search || resource.name.toLowerCase().includes(search))
    }

    async get(id: string): Promise<CloudResource | null> {
        if (!id.includes('/')) {
            if ((await this.armNamespaceNames(await this.subscription())).has(id.toLowerCase())) return null
            const resource = await this.legacy.get(id)
            if (resource) {
                resource.metadata.managementPlane = 'legacy'
                resource.metadata.childrenUnavailableReason = 'This namespace was created through the legacy API and is not an ARM resource. Child management requires an ARM namespace.'
            }
            return resource
        }
        const record = await this.json<ArmResource>(await this.path(id), {}, true)
        if (!record) return null
        const resource = this.resource(record)
        const type = resource.type
        if (type === 'servicebus-namespace') {
            resource.metadata.queues = await this.readChildren(resource, record, 'queues')
            resource.metadata.topics = await this.readChildren(resource, record, 'topics')
        } else if (type === 'servicebus-topic') {
            resource.metadata.subscriptions = await this.readChildren(resource, record, 'subscriptions')
        }
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const kind = String(input.values.kind || 'namespace')
        if (!['namespace', 'queue', 'topic', 'subscription'].includes(kind)) throw new ValidationError('Invalid Service Bus resource kind')
        const name = required(input.values.namespaceName, 'name')
        if (kind === 'namespace' && (!/^[A-Za-z][A-Za-z0-9-]{4,48}[A-Za-z0-9]$/.test(name) || /-(sb|mgmt)$/i.test(name))) throw new ValidationError('Invalid Service Bus namespace name')
        if (kind !== 'namespace' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,258}[A-Za-z0-9]$|^[A-Za-z0-9]$/.test(name)) throw new ValidationError('Invalid Service Bus entity name')
        let id: string
        let body: Record<string, unknown>
        if (kind === 'namespace') {
            const group = required(input.values.resourceGroup, 'resourceGroup')
            const groups = await this.listPath(`/subscriptions/${await this.subscription()}/resourceGroups?api-version=2021-04-01`)
            if (!groups.some(item => item.name?.toLowerCase() === group.toLowerCase())) throw new ValidationError('Resource group does not exist; create it first')
            id = `${group}/${name}`
            body = {location: input.values.location || azureLocation(), sku: {name: 'Standard', tier: 'Standard'}, properties: {}}
        } else {
            const parentId = required(input.values[`${kind}ParentId`] ?? input.values.parentId, 'parentId')
            parseId(parentId, kind === 'subscription' ? [4] : [2])
            if (kind === 'subscription' && parentId.split('/')[2] !== 'topics') throw new ValidationError('A subscription requires a topic parent')
            if (!await this.get(parentId)) throw new ValidationError('Parent resource does not exist')
            id = `${parentId}/${kind === 'queue' ? 'queues' : kind === 'topic' ? 'topics' : 'subscriptions'}/${name}`
            body = {properties: {}}
        }
        const path = await this.path(id)
        const lockKey = JSON.stringify([this.client.endpoint, this.client.accountName, path.toLowerCase()])
        return withCreateLock(lockKey, async () => {
            if (await this.json(path, {}, true)) throw new ConflictError(`${name} already exists`)
            if (kind === 'namespace' && await this.legacy.get(name)) {
                const armManaged = await this.armNamespaceNames(await this.subscription()).then(names => names.has(name.toLowerCase()), () => undefined)
                throw new ConflictError(armManaged === undefined ? `${name} already exists`
                    : armManaged ? `${name} already exists as an ARM namespace` : `${name} already exists in the legacy API`)
            }
            const record = await this.json<ArmResource>(path, {method: 'PUT', body: JSON.stringify(body)})
            if (!record) throw new RuntimeError('Azure create returned no resource')
            return this.resource(record)
        })
    }

    async delete(id: string): Promise<void> {
        if (!id.includes('/')) {
            if ((await this.armNamespaceNames(await this.subscription())).has(id.toLowerCase())) throw new ValidationError('This namespace is ARM-managed. Use its scoped ARM resource id.')
            return this.legacy.delete(id)
        }
        await this.json(await this.path(id), {method: 'DELETE'})
    }

    private async path(id: string): Promise<string> {
        const parts = parseId(id, [2, 4, 6])
        if (parts.length > 2 && !['queues', 'topics'].includes(parts[2])) throw new ValidationError('Invalid child collection')
        if (parts.length === 6 && (parts[2] !== 'topics' || parts[4] !== 'subscriptions')) throw new ValidationError('Invalid subscription id')
        const [group, namespace, ...children] = parts
        return `/subscriptions/${await this.subscription()}/resourceGroups/${encodeURIComponent(group)}/providers/Microsoft.ServiceBus/namespaces/${[namespace, ...children].map(encodeURIComponent).join('/')}?api-version=${VERSION}`
    }

    private resource(record: ArmResource): CloudResource {
        const match = record.id.match(/resourceGroups\/([^/]+)\/providers\/Microsoft.ServiceBus\/namespaces\/(.+)$/i)
        if (!match) throw new RuntimeError('Service Bus returned an invalid ARM id')
        const parts = match[2].split('/')
        const kind = parts.length === 1 ? 'namespace' : parts.length === 5 ? 'subscription' : parts[1] === 'queues' ? 'queue' : 'topic'
        const properties = record.properties ?? {}
        return {id: `${match[1]}/${match[2]}`, name: parts.at(-1)!, cloud: this.cloud, service: this.service,
            type: `servicebus-${kind}`, region: record.location ?? null, createdAt: null,
            status: typeof properties.status === 'string' ? properties.status : typeof properties.provisioningState === 'string' ? properties.provisioningState : null,
            metadata: {resourceId: record.id, resourceGroup: match[1], namespace: parts[0],
                parentId: parts.length > 1 ? `${match[1]}/${parts.slice(0, -2).join('/')}` : null,
                managementPlane: 'ARM', ...properties, armChildParent: kind === 'namespace' || kind === 'topic'}}
    }

    private async readChildren(parent: CloudResource, record: ArmResource, collection: string): Promise<ArmResource[]> {
        try {
            return await this.listPath(`${record.id}/${collection}?api-version=${VERSION}`)
        } catch (error) {
            if (!collectionUnavailable(error)) throw error
            parent.metadata[`${collection}UnavailableReason`] = error.message
            return []
        }
    }

    private async armNamespaceNames(selected: string, namespaces?: ArmResource[]): Promise<Set<string>> {
        const subscriptions = await this.listPath('/subscriptions') as unknown as {subscriptionId?: string}[]
        const ids = new Set([selected, ...subscriptions.flatMap(item => item.subscriptionId ? [encodeURIComponent(item.subscriptionId)] : [])])
        const limited = discoveryLimiter()
        const groups = await Promise.all([...ids].map(id => id === selected && namespaces
            ? namespaces
            : limited(() => this.armNamespaces(id))))
        return new Set(groups.flat().map(namespace => namespace.name.toLowerCase()))
    }

    private async armNamespaces(subscription: string): Promise<ArmResource[]> {
        return this.listPath(`/subscriptions/${subscription}/providers/Microsoft.ServiceBus/namespaces?api-version=${VERSION}`, true)
    }

    private async subscription(): Promise<string> {
        const result = await this.json<{value?: {subscriptionId?: string}[]}>('/subscriptions')
        const id = azureSubscriptionId(result?.value?.[0]?.subscriptionId ?? '')
        if (!id) throw new RuntimeError('Azure runtime returned no subscription')
        return encodeURIComponent(id)
    }

    private async json<T>(path: string, init: RequestInit = {}, missing = false): Promise<T | null> {
        const response = await this.client.fetch(path, {
            ...init, headers: {accept: 'application/json', 'content-type': 'application/json', ...(init.headers ?? {})},
        }, {emptyOnNotFound: missing, includeStorageApiVersion: false})
        if (!response || response.status === 204) return null
        const text = await response.text()
        return text ? JSON.parse(text) as T : null
    }

    private async listPath(path: string, optionalArmCollection = false): Promise<ArmResource[]> {
        const resources: ArmResource[] = []
        const seen = new Set<string>()
        let next: string | null = path
        while (next) {
            if (seen.has(next) || seen.size >= 100) throw new RuntimeError('Azure runtime returned a pagination loop')
            seen.add(next)
            let page: {value?: ArmResource[]; nextLink?: string} | null
            try {
                page = await this.json(next)
            } catch (error) {
                if (optionalArmCollection && seen.size === 1 && armUnavailable(error)) return []
                throw error
            }
            resources.push(...(page?.value ?? []))
            if (!page?.nextLink) break
            const url: URL = new URL(page.nextLink, this.client.endpoint)
            next = url.pathname + url.search
        }
        return resources
    }
}

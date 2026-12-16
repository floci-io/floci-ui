import {azure, azureLocation, azureSubscriptionId, type AzureRuntimeClient} from '../azure'
import {ConflictError, NotFoundError, NotImplementedByRuntimeError, NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {azureMonitorSchema} from '../cloud-spi/azureMonitorSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

const VERSION = '2023-09-01'
const createLocks = new Map<string, Promise<unknown>>()

function withCreateLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const run = (createLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(action)
    const tracked = run.catch(() => undefined)
    createLocks.set(key, tracked)
    void tracked.then(() => {
        if (createLocks.get(key) === tracked) createLocks.delete(key)
    })
    return run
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

export class AzureMonitorAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'cloudwatch' as const
    constructor(private readonly client: AzureRuntimeClient = azure) {}
    schema(): ServiceSchema { return azureMonitorSchema() }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const records = await this.listPath(`/subscriptions/${subscription}/providers/Microsoft.OperationalInsights/workspaces?api-version=${VERSION}`)
        records.push(...await this.listPath(`/subscriptions/${subscription}/providers/Microsoft.Insights/components?api-version=2020-02-02`, true))
        const search = query.search?.trim().toLowerCase()
        return records.map(record => this.resource(record)).filter(resource => !search || resource.name.toLowerCase().includes(search))
    }

    async get(id: string): Promise<CloudResource | null> {
        const path = await this.path(id)
        const record = await this.json<ArmResource>(path, {}, true)
        if (!record) return null
        const resource = this.resource(record)
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = required(input.values.name, 'name')
        const group = required(input.values.resourceGroup, 'resourceGroup')
        if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,61}[A-Za-z0-9]$/.test(name)) throw new ValidationError('Workspace name must be 4-63 letters, digits or hyphens, starting and ending with a letter or digit')
        const value = input.values.retentionInDays
        const omitted = value === undefined || (typeof value === 'string' && !value.trim())
        if (!omitted && typeof value !== 'number' && typeof value !== 'string') throw new ValidationError('Retention must be a whole number from 30 to 730 days')
        const retention = omitted ? 30 : Number(value)
        if (!Number.isInteger(retention) || retention < 30 || retention > 730) throw new ValidationError('Retention must be a whole number from 30 to 730 days')
        const body = {location: input.values.location || azureLocation(), properties: {sku: {name: 'PerGB2018'}, retentionInDays: retention}}
        const id = `workspace/${group}/${name}`
        const subscription = await this.subscription()
        const groups = await this.json<{value?: {name?: string}[]}>(`/subscriptions/${subscription}/resourceGroups?api-version=2021-04-01`)
        if (!groups?.value?.some(item => item.name?.toLowerCase() === group.toLowerCase())) throw new ValidationError('Resource group does not exist; create it first')
        const path = await this.path(id, subscription)
        const lockKey = JSON.stringify([this.client.endpoint.replace(/\/+$/, ''), subscription.toLowerCase(), group.toLowerCase(), name.toLowerCase()])
        return withCreateLock(lockKey, async () => {
            if (await this.json<ArmResource>(path, {}, true)) throw new ConflictError(`${name} already exists`)
            const record = await this.json<ArmResource>(path, {method: 'PUT', body: JSON.stringify(body)})
            if (!record) throw new RuntimeError('Azure create returned no resource')
            return this.resource(record)
        })
    }

    async delete(id: string): Promise<void> {
        if (parseId(id, [3])[0] !== 'workspace') throw new NotSupportedError('Only workspaces can be deleted from this view')
        await this.json(await this.path(id), {method: 'DELETE'})
    }

    private async path(id: string, subscription?: string): Promise<string> {
        const [type, group, name] = parseId(id, [3])
        if (type !== 'workspace' && type !== 'component') throw new ValidationError('Invalid Monitor resource type')
        const provider = type === 'workspace' ? 'Microsoft.OperationalInsights/workspaces' : 'Microsoft.Insights/components'
        const version = type === 'workspace' ? VERSION : '2020-02-02'
        return `/subscriptions/${subscription ?? await this.subscription()}/resourceGroups/${encodeURIComponent(group)}/providers/${provider}/${encodeURIComponent(name)}?api-version=${version}`
    }

    private resource(record: ArmResource): CloudResource {
        const group = record.id.match(/resourceGroups\/([^/]+)/i)?.[1]
        if (!group || !record.name) throw new RuntimeError('Azure resource has no group or name')
        const properties = record.properties ?? {}
        const component = /\/Microsoft.Insights\/components\//i.test(record.id)
        const type = component ? 'component' : 'workspace'
        const createdAt = properties[component ? 'CreationDate' : 'createdDate']
        return {id: `${type}/${group}/${record.name}`, name: record.name, cloud: this.cloud, service: this.service,
            type, region: record.location ?? null, createdAt: typeof createdAt === 'string' ? createdAt : null,
            status: typeof properties.provisioningState === 'string' ? properties.provisioningState : null,
            ...(component ? {unavailableActions: {delete: 'Only workspaces can be deleted from this view'}} : {}),
            metadata: {resourceId: record.id, resourceGroup: group, workspaceId: properties.customerId,
                retentionInDays: properties.retentionInDays, sku: (properties.sku as {name?: string} | undefined)?.name,
                connectionString: properties.ConnectionString, applicationId: properties.AppId, tags: Object.entries(record.tags ?? {}).map(([key, value]) => ({key, value}))}}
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

    private async listPath(path: string, optionalCollection = false): Promise<ArmResource[]> {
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
                if (optionalCollection && seen.size === 1 && (error instanceof NotFoundError || error instanceof NotImplementedByRuntimeError)) return []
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

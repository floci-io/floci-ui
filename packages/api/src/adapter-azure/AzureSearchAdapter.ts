import {azure, azureLocation, azureSubscriptionId, type AzureRuntimeClient} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {azureSearchSchema} from '../cloud-spi/azureSearchSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

const VERSION = '2025-05-01'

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

export class AzureSearchAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'search' as const
    constructor(private readonly client: AzureRuntimeClient = azure) {}
    schema(): ServiceSchema { return azureSearchSchema() }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const records = await this.listPath(`/subscriptions/${subscription}/providers/Microsoft.Search/searchServices?api-version=${VERSION}`)
        const search = query.search?.trim().toLowerCase()
        return records.map(record => this.resource(record)).filter(resource => !search || resource.name.toLowerCase().includes(search))
    }

    async get(id: string): Promise<CloudResource | null> {
        const path = await this.path(id)
        const record = await this.json<ArmResource>(path, {}, true)
        if (!record) return null
        const resource = this.resource(record)
        const name = encodeURIComponent(record.name)
        try {
            const keys = await this.json<{primaryKey?: string}>(path.replace('?', '/listAdminKeys?'), {method: 'POST'})
            if (!keys?.primaryKey) throw new RuntimeError('No search admin key returned')
            const headers = {'api-key': keys.primaryKey}
            const indexes = await this.listPath(`/${name}-search/indexes?api-version=2025-09-01`, {headers})
            resource.metadata.indexes = await Promise.all(indexes.map(async index => {
                const stats = await this.json<{documentCount?: number}>(`/${name}-search/indexes/${encodeURIComponent(index.name)}/search.stats?api-version=2025-09-01`, {headers})
                return {name: index.name, documentCount: stats?.documentCount ?? null}
            }))
        } catch {
            resource.metadata.indexesUnavailableReason = 'Index details could not be loaded. The runtime must provide an admin key and allow data-plane reads.'
        }
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = required(input.values.name, 'name')
        const group = required(input.values.resourceGroup, 'resourceGroup')
        if (!/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])$/.test(name) || (name.includes('--') || name[1] === '-')) throw new ValidationError('Search name must be 2-60 lowercase letters, digits or single hyphens, starting and ending with a letter or digit')
        const sku = input.values.sku || 'basic'
        if (!['free', 'basic', 'standard', 'standard2', 'standard3', 'storage_optimized_l1', 'storage_optimized_l2'].includes(String(sku))) throw new ValidationError('Invalid search SKU')
        const body = {location: input.values.location || azureLocation(), sku: {name: sku}, properties: {replicaCount: 1, partitionCount: 1}}
        const id = `${group}/${name}`
        const subscription = await this.subscription()
        const groups = await this.json<{value?: {name?: string}[]}>(`/subscriptions/${subscription}/resourceGroups?api-version=2021-04-01`)
        if (!groups?.value?.some(item => item.name?.toLowerCase() === group.toLowerCase())) throw new ValidationError('Resource group does not exist; create it first')
        if (await this.json<ArmResource>(await this.path(id), {}, true)) throw new ConflictError(`${name} already exists`)
        const record = await this.json<ArmResource>(await this.path(id), {method: 'PUT', body: JSON.stringify(body)})
        if (!record) throw new RuntimeError('Azure create returned no resource')
        return this.resource(record)
    }

    async delete(id: string): Promise<void> {
        await this.json(await this.path(id), {method: 'DELETE'})
    }

    private async path(id: string): Promise<string> {
        const [group, name] = parseId(id, [2])
        return `/subscriptions/${await this.subscription()}/resourceGroups/${encodeURIComponent(group)}/providers/Microsoft.Search/searchServices/${encodeURIComponent(name)}?api-version=${VERSION}`
    }

    private resource(record: ArmResource): CloudResource {
        const group = record.id.match(/resourceGroups\/([^/]+)/i)?.[1]
        if (!group || !record.name) throw new RuntimeError('Azure resource has no group or name')
        const properties = record.properties ?? {}
        return {id: `${group}/${record.name}`, name: record.name, cloud: this.cloud, service: this.service,
            type: 'search-service', region: record.location ?? null, createdAt: null,
            status: String(properties.status ?? properties.provisioningState ?? ''),
            metadata: {resourceId: record.id, resourceGroup: group, sku: record.sku?.name,
                provisioningState: properties.provisioningState, endpoint: properties.endpoint, tags: Object.entries(record.tags ?? {}).map(([key, value]) => ({key, value}))}}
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

    private async listPath(path: string, init: RequestInit = {}): Promise<ArmResource[]> {
        const resources: ArmResource[] = []
        const seen = new Set<string>()
        let next: string | null = path
        while (next) {
            if (seen.has(next) || seen.size >= 100) throw new RuntimeError('Azure runtime returned a pagination loop')
            seen.add(next)
            const page: {value?: ArmResource[]; nextLink?: string} | null = await this.json(next, init)
            resources.push(...(page?.value ?? []))
            if (!page?.nextLink) break
            const url: URL = new URL(page.nextLink, this.client.endpoint)
            next = url.pathname + url.search
        }
        return resources
    }
}

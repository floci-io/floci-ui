import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {ociNoSqlSchema} from '../cloud-spi/noSqlSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

const API = '/20190828'
interface Table {id?: string; name?: string; compartmentId?: string; lifecycleState?: string; timeCreated?: string; ddlStatement?: string; schema?: unknown; tableLimits?: {capacityMode?: string; maxReadUnits?: number; maxWriteUnits?: number; maxStorageInGBs?: number}}
interface Index {name?: string; lifecycleState?: string; keys?: unknown[]}

export class OciNoSqlAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'nosql' as const
    private readonly availability: OciServiceAvailability
    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'nosql', 'NoSQL')
    }
    async resolveDescriptorOverride() { return this.availability.resolve() }
    schema(): ServiceSchema { return ociNoSqlSchema() }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const tables = await this.pages<Table>(`${API}/tables?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        const search = query.search?.trim().toLowerCase()
        return tables.filter(table => table.lifecycleState !== 'DELETED').map(table => this.resource(table)).filter(row => !search || row.name.toLowerCase().includes(search))
    }
    async get(id: string): Promise<CloudResource | null> {
        const path = this.path(id)
        const table = await this.client.json<Table>(path, {}, {emptyOnNotFound: true})
        if (!table || table.lifecycleState === 'DELETED') return null
        const resource = this.resource(table)
        resource.metadata.indexes = await this.pages<Index>(`${path}/indexes`)
        return resource
    }
    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = required(input.values.name, 'name')
        const ddlStatement = required(input.values.ddlStatement, 'ddlStatement')
        const response = await this.client.fetch(`${API}/tables`, {
            method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({name, compartmentId: this.client.tenancyId, ddlStatement,
                tableLimits: {capacityMode: 'PROVISIONED', maxReadUnits: units(input.values.readUnits), maxWriteUnits: units(input.values.writeUnits), maxStorageInGBs: units(input.values.storageInGBs)}}),
        })
        const workId = response?.headers.get('opc-work-request-id')
        if (!workId) throw new RuntimeError('OCI NoSQL create returned no work request id')
        const work = await this.client.json<{status?: string; resources?: {identifier?: string; entityType?: string}[]}>(`${API}/workRequests/${encodeURIComponent(workId)}`)
        if (work?.status === 'FAILED' || work?.status === 'CANCELED') throw new RuntimeError(`OCI NoSQL create work request ${work.status}`)
        const id = work?.resources?.find(resource => resource.entityType?.toLowerCase() === 'table')?.identifier
        if (!id) throw new RuntimeError('OCI NoSQL work request returned no table id')
        const table = await this.get(id)
        if (!table) throw new RuntimeError('The created OCI NoSQL table could not be read')
        return table
    }
    async delete(id: string): Promise<void> { await this.client.fetch(this.path(id), {method: 'DELETE'}) }
    private path(id: string): string {
        if (!id.startsWith('ocid1.nosqltable.')) throw new ValidationError('A table OCID is required')
        return `${API}/tables/${encodeURIComponent(id)}`
    }
    private async pages<T>(path: string): Promise<T[]> {
        const items: T[] = []
        const seen = new Set<string>()
        let token: string | null = null
        do {
            const response = await this.client.fetch(token ? `${path}${path.includes('?') ? '&' : '?'}page=${encodeURIComponent(token)}` : path)
            if (!response) return items
            const body = await response.json() as {items?: T[]}
            items.push(...(body.items ?? []))
            token = response.headers.get('opc-next-page')
            if (token && (seen.has(token) || seen.size >= 100)) throw new RuntimeError('OCI NoSQL pagination did not finish')
            if (token) seen.add(token)
        } while (token)
        return items
    }
    private resource(table: Table): CloudResource {
        if (!table.id || !table.name) throw new RuntimeError('OCI NoSQL returned a table without an id or name')
        return {id: table.id, name: table.name, cloud: this.cloud, service: this.service, type: 'nosql-table', region: this.client.region,
            createdAt: table.timeCreated ?? null, status: table.lifecycleState ?? null, engine: 'Oracle NoSQL',
            metadata: {compartmentId: table.compartmentId, ddlStatement: table.ddlStatement, schema: table.schema, tableLimits: table.tableLimits}}
    }
}
function required(value: unknown, name: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${name} is required`)
    return value.trim()
}
function units(value: unknown): number {
    if (value === undefined || (typeof value === 'string' && !value.trim())) return 1
    if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !/^\d+$/.test(value.trim()))) throw new ValidationError('Capacity must be a positive whole number')
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 1) throw new ValidationError('Read units, write units and storage must be positive whole numbers')
    return number
}

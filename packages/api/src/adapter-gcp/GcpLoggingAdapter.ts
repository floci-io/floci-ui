import type {CollectionPage, ChildItem, ItemStoreAdapter, PageQuery} from '../cloud-spi/childCollections'
import {NotFoundError, NotImplementedByRuntimeError, NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {gcpLogsSchema} from '../cloud-spi/logsSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema, UpdateResourceInput} from '../cloud-spi/types'
import {gcp, type GcpRuntimeClient} from '../gcp'

interface LogEntry {
    insertId?: string
    timestamp?: string
    receiveTimestamp?: string
    severity?: string
    textPayload?: string
    jsonPayload?: unknown
    resource?: {type?: string; labels?: Record<string, string>}
    labels?: Record<string, string>
}

interface LogEntryPage {
    entries?: LogEntry[]
    nextPageToken?: string
}

interface LogListPage {
    logNames?: string[]
    nextPageToken?: string
}

export class GcpLoggingAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'logs' as const
    readonly items: ItemStoreAdapter

    constructor(private readonly client: GcpRuntimeClient = gcp) {
        this.items = new GcpLogEntries(client)
    }

    schema(): ServiceSchema {
        return gcpLogsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = query.filters?.kind
        if (kind && kind !== 'logs' && kind !== 'sinks') throw new ValidationError('Invalid Cloud Logging resource type')
        if (kind === 'sinks') return this.listSinks(query.search)
        const path = `/v2/projects/${encodeURIComponent(this.client.project)}/logs`
        const logNames: string[] = []
        let pageToken: string | undefined
        do {
            const pagePath = pageToken ? `${path}?pageToken=${encodeURIComponent(pageToken)}` : path
            const response = await this.client.json<LogListPage>(pagePath)
            logNames.push(...(response?.logNames ?? []))
            pageToken = response?.nextPageToken || undefined
        } while (pageToken)
        const search = query.search?.trim().toLowerCase()
        const resources = logNames
            .filter((name) => !search || displayName(name).toLowerCase().includes(search))
            .map(toResource)
        return kind === 'logs' ? resources : [...resources, ...await this.listSinks(query.search, true)]
    }

    async health(): Promise<void> {
        await this.client.fetch(`/v2/projects/${encodeURIComponent(this.client.project)}/logs?pageSize=1`, {method: 'GET'})
    }

    async get(id: string): Promise<CloudResource | null> {
        if (this.isSink(id)) {
            const sink = await this.client.json<LogSink>(this.sinkPath(id), {}, {emptyOnNotFound: true})
            return sink ? this.sinkResource(sink) : null
        }
        assertLogName(id, this.client.project)
        return (await this.list({filters: {kind: 'logs'}})).find((log) => log.id === id) ?? null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = text(input.values.name, 'name')
        const destination = text(input.values.destination, 'destination')
        const sink = await this.sinkCollection<LogSink>(`/v2/projects/${encodeURIComponent(this.client.project)}/sinks?uniqueWriterIdentity=true`, {
            method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({name, destination, filter: input.values.filter ?? '', disabled: false}),
        })
        if (!sink?.name) throw new RuntimeError('Cloud Logging did not return the created sink')
        return this.sinkResource(sink)
    }

    async update(id: string, input: UpdateResourceInput): Promise<CloudResource> {
        const path = this.sinkPath(id)
        const value = input.values.disabled
        if (value !== true && value !== false && value !== 'true' && value !== 'false') throw new ValidationError('disabled must be true or false')
        const current = await this.client.json<LogSink>(path, {}, {emptyOnNotFound: true})
        if (!current) throw new NotFoundError('Log sink not found')
        const uniqueWriter = current.writerIdentity && current.writerIdentity !== 'serviceAccount:cloud-logs@system.gserviceaccount.com'
        const sink = await this.client.json<LogSink>(`${path}?updateMask=disabled${uniqueWriter ? '&uniqueWriterIdentity=true' : ''}`, {
            method: 'PATCH', headers: {'content-type': 'application/json'}, body: JSON.stringify({disabled: value === true || value === 'true'}),
        })
        if (!sink) throw new RuntimeError('Cloud Logging did not return the updated sink')
        return this.sinkResource(sink)
    }

    async delete(id: string): Promise<void> {
        if (!this.isSink(id)) throw new NotSupportedError('Deleting a Cloud Logging log is not available in the console.')
        await this.client.fetch(this.sinkPath(id), {method: 'DELETE'})
    }

    private isSink(id: string): boolean { return id.startsWith(`projects/${this.client.project}/sinks/`) }
    private sinkPath(id: string): string {
        const prefix = `projects/${this.client.project}/sinks/`
        const name = id.slice(prefix.length)
        if (!id.startsWith(prefix) || !name || name.includes('/') || ['.', '..'].includes(name)) throw new ValidationError('Sink must belong to the configured GCP project')
        return `/v2/projects/${encodeURIComponent(this.client.project)}/sinks/${encodeURIComponent(name)}`
    }
    private async listSinks(search?: string, unsupportedAsEmpty = false): Promise<CloudResource[]> {
        const sinks: CloudResource[] = []
        let token: string | undefined
        for (let page = 0; page < 100; page++) {
            const params = new URLSearchParams({pageSize: '100'})
            if (token) params.set('pageToken', token)
            const path = `/v2/projects/${encodeURIComponent(this.client.project)}/sinks?${params}`
            const result = page === 0
                ? await this.sinkCollection<{sinks?: LogSink[]; nextPageToken?: string}>(path, {}, unsupportedAsEmpty)
                : await this.client.json<{sinks?: LogSink[]; nextPageToken?: string}>(path)
            sinks.push(...(result?.sinks ?? []).map(sink => this.sinkResource(sink)))
            token = result?.nextPageToken
            if (!token) {
                const text = search?.trim().toLowerCase()
                return sinks.filter(sink => !text || sink.name.toLowerCase().includes(text))
            }
        }
        throw new RuntimeError('Cloud Logging sink pagination did not finish')
    }
    private async sinkCollection<T>(path: string, init: RequestInit = {}, unsupportedAsEmpty = false): Promise<T | null> {
        try {
            return await this.client.json<T>(path, init)
        } catch (error) {
            if (error instanceof NotFoundError || error instanceof NotImplementedByRuntimeError) {
                if (unsupportedAsEmpty) return null
                throw new NotImplementedByRuntimeError('Cloud Logging sinks require Floci-GCP 0.12.0 or newer. Logs and entries remain available.', {cause: error})
            }
            throw error
        }
    }

    private sinkResource(sink: LogSink): CloudResource {
        if (!sink.name) throw new RuntimeError('Cloud Logging returned a sink without a name')
        return {id: `projects/${this.client.project}/sinks/${sink.name}`, name: sink.name, cloud: 'gcp', service: 'logs',
            type: 'log-sink', region: null, createdAt: sink.createTime ?? null,
            status: sink.disabled ? 'DISABLED' : 'ENABLED',
            metadata: {provider: 'gcp', destination: sink.destination, filter: sink.filter, writerIdentity: sink.writerIdentity, disabled: sink.disabled ?? false, exclusions: sink.exclusions}}
    }

}

class GcpLogEntries implements ItemStoreAdapter {
    constructor(private readonly client: GcpRuntimeClient) {}

    listItems(resourceId: string, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        return this.read(resourceId, '', page)
    }

    queryItems(resourceId: string, query: string, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        const clauses = query.trim() ? query.trim().split(/\s+AND\s+/i) : []
        if (clauses.some((clause) => !validClause(clause))) {
            throw new ValidationError('Only severity and timestamp comparisons are supported for Cloud Logging.')
        }
        return this.read(resourceId, clauses.join(' AND '), page)
    }

    private async read(resourceId: string, query: string, page: PageQuery): Promise<CollectionPage<ChildItem>> {
        assertLogName(resourceId, this.client.project)
        const response = await this.client.json<LogEntryPage>('/v2/entries:list', {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                resourceNames: [`projects/${this.client.project}`],
                filter: `logName="${resourceId}"${query ? ` AND ${query}` : ''}`,
                orderBy: 'timestamp desc',
                pageSize: page.limit ?? 100,
                ...(page.cursor ? {pageToken: page.cursor} : {}),
            }),
        })
        return {
            items: (response?.entries ?? []).map((entry, index): ChildItem => ({
                id: entry.insertId ?? `${entry.timestamp ?? ''}-${index}`,
                collectionId: null,
                timestamp: entry.timestamp ?? null,
                body: {
                    message: entry.textPayload ?? (entry.jsonPayload === undefined ? '' : JSON.stringify(entry.jsonPayload)),
                    severity: entry.severity ?? 'DEFAULT',
                    ...(entry.jsonPayload === undefined ? {} : {jsonPayload: entry.jsonPayload}),
                },
                metadata: {
                    resourceType: entry.resource?.type,
                    resourceLabels: entry.resource?.labels,
                    labels: entry.labels,
                    receiveTimestamp: entry.receiveTimestamp,
                },
            })),
            nextCursor: response?.nextPageToken || null,
        }
    }
}

function assertLogName(name: string, project: string): void {
    const prefix = `projects/${project}/logs/`
    if (!name.startsWith(prefix) || name.length === prefix.length || /["\\\r\n]/.test(name)) {
        throw new ValidationError('Log name must belong to the configured GCP project.')
    }
}

function validClause(clause: string): boolean {
    if (/^severity(?:=|>=|<=|>|<)(DEFAULT|DEBUG|INFO|NOTICE|WARNING|ERROR|CRITICAL|ALERT|EMERGENCY)$/.test(clause)) return true
    const match = clause.match(/^timestamp(?:=|>=|<=|>|<)"([^"]+)"$/)
    return Boolean(match && Number.isFinite(Date.parse(match[1])))
}

function displayName(logName: string): string {
    const suffix = logName.split('/logs/').at(-1) ?? logName
    try {
        return decodeURIComponent(suffix)
    } catch {
        return suffix
    }
}

function toResource(logName: string): CloudResource {
    return {
        id: logName,
        name: displayName(logName),
        cloud: 'gcp',
        service: 'logs',
        type: 'log-group',
        region: null,
        createdAt: null,
        unavailableActions: {update: 'Logs cannot be enabled or disabled; edit a sink instead.', delete: 'Deleting logs is not available in the console.'},
        metadata: {provider: 'gcp', logName},
    }
}

interface LogSink {name?: string; destination?: string; filter?: string; writerIdentity?: string; disabled?: boolean; exclusions?: unknown[]; createTime?: string}
function text(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

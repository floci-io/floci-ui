import {NotFoundError, NotImplementedByRuntimeError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CreateResourceInput} from '../cloud-spi/types'
import type {GcpRuntimeClient} from '../gcp'

export const MONITORING_COLLECTIONS = ['alertPolicies', 'notificationChannels', 'uptimeCheckConfigs'] as const
export type MonitoringCollection = typeof MONITORING_COLLECTIONS[number]
interface Configuration {name?: string; displayName?: string; [field: string]: unknown}

export class GcpMonitoringConfiguration {
    constructor(private readonly client: GcpRuntimeClient) {}
    owns(id: string): boolean { return id.startsWith('projects/') }
    private async path(id: string): Promise<string> {
        const parts = id.split('/')
        if (parts.length !== 4 || parts[0] !== 'projects' || !MONITORING_COLLECTIONS.includes(parts[2] as MonitoringCollection) || !parts[3] || ['.', '..'].includes(parts[3])) throw new ValidationError('Invalid Monitoring configuration name for this project')
        if (parts[1] !== this.client.project) {
            if (!/^\d+$/.test(parts[1]) && !/^\d+$/.test(this.client.project)) throw new ValidationError('Invalid Monitoring configuration name for this project')
            const project = await this.client.json<{projectId?: string; projectNumber?: string}>(`/v1/projects/${encodeURIComponent(this.client.project)}`, {}, {emptyOnNotFound: true})
            const aliases = [project?.projectId, project?.projectNumber]
            if (!aliases.includes(this.client.project) || !aliases.includes(parts[1])) throw new ValidationError('Invalid Monitoring configuration name for this project')
        }
        return `/v3/${parts.map(encodeURIComponent).join('/')}`
    }
    async list(kind: MonitoringCollection, unsupportedAsEmpty = false): Promise<CloudResource[]> {
        const resources: CloudResource[] = []
        let token: string | undefined
        for (let page = 0; page < 100; page++) {
            const params = new URLSearchParams({pageSize: '100'})
            if (token) params.set('pageToken', token)
            const result = await this.collectionRequest<{[key: string]: unknown}>(kind, {}, `?${params}`, unsupportedAsEmpty && page === 0)
            const records = result?.[kind] as Configuration[] | undefined
            resources.push(...(records ?? []).map(record => this.resource(record, kind)))
            token = typeof result?.nextPageToken === 'string' ? result.nextPageToken : undefined
            if (!token) return resources
        }
        throw new RuntimeError('Monitoring configuration pagination did not finish')
    }
    private async collectionRequest<T>(kind: MonitoringCollection, init: RequestInit = {}, query = '', unsupportedAsEmpty = false): Promise<T | null> {
        try {
            return await this.client.json<T>(`/v3/projects/${encodeURIComponent(this.client.project)}/${kind}${query}`, init)
        } catch (error) {
            if (error instanceof NotFoundError || error instanceof NotImplementedByRuntimeError) {
                if (unsupportedAsEmpty) return null
                throw new NotImplementedByRuntimeError(`Cloud Monitoring ${kind} requires Floci-GCP 0.14.0 or newer. Metric descriptors remain available.`, {cause: error})
            }
            throw error
        }
    }
    async get(id: string): Promise<CloudResource | null> {
        const record = await this.client.json<Configuration>(await this.path(id), {}, {emptyOnNotFound: true})
        return record ? this.resource(record, id.split('/')[2] as MonitoringCollection) : null
    }
    async create(input: CreateResourceInput): Promise<CloudResource> {
        const kind = input.values.kind as MonitoringCollection
        if (!MONITORING_COLLECTIONS.includes(kind)) throw new ValidationError('Invalid Monitoring resource type')
        let body: unknown = input.values.configuration
        if (typeof body === 'string') {
            try { body = JSON.parse(body) } catch { throw new ValidationError('Configuration must be valid JSON') }
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Configuration must be a JSON object')
        const record = await this.collectionRequest<Configuration>(kind, {
            method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
        })
        if (!record?.name) throw new RuntimeError('Monitoring returned no created resource name')
        return this.resource(record, kind)
    }
    async delete(id: string): Promise<void> { await this.client.fetch(await this.path(id), {method: 'DELETE'}) }
    private resource(record: Configuration, kind: MonitoringCollection): CloudResource {
        if (!record.name) throw new RuntimeError('Monitoring returned a configuration without a name')
        const {name, displayName, ...properties} = record
        if (kind === 'alertPolicies') properties.notificationChannels = record.notificationChannels ?? []
        if (kind === 'notificationChannels') delete properties.sensitiveLabels
        if (kind === 'notificationChannels' && properties.labels && typeof properties.labels === 'object') {
            properties.labels = Object.fromEntries(Object.entries(properties.labels).filter(([key]) => !credentialLabel(key)))
        }
        if (kind === 'uptimeCheckConfigs' && properties.httpCheck && typeof properties.httpCheck === 'object') {
            const check = {...properties.httpCheck as Record<string, unknown>}
            delete check.authInfo
            delete check.serviceAgentAuthentication
            if (check.headers && typeof check.headers === 'object') {
                check.headers = Object.fromEntries(Object.entries(check.headers).filter(([key]) => !credentialHeader(key)))
            }
            properties.httpCheck = check
        }
        return {id: name, name: displayName || name.split('/').at(-1)!, cloud: 'gcp', service: 'cloudwatch',
            type: kind === 'alertPolicies' ? 'alert-policy' : kind === 'notificationChannels' ? 'notification-channel' : 'uptime-check',
            region: null, createdAt: null, status: typeof properties.enabled === 'boolean' ? properties.enabled ? 'ENABLED' : 'DISABLED' : null,
            metadata: {resourcePath: name, displayName, ...properties}}
    }
}

function credentialLabel(key: string): boolean {
    return /username|password|secret|token|api[_-]?key|service[_-]?key|authorization/i.test(key)
}
function credentialHeader(key: string): boolean {
    return /^(proxy-)?authorization$|^(set-)?cookie$|api[_-]?key|token|secret|password|credential/i.test(key)
}

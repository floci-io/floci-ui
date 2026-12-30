import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    GCP_SERVICE_NAME_MESSAGE,
    GCP_SERVICE_NAME_PATTERN,
    GCP_SERVICE_STATES,
    gcpServiceUsageSchema,
} from '../cloud-spi/serviceUsageSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
    UpdateResourceInput,
} from '../cloud-spi/types'
import {gcp, type GcpRuntimeClient} from '../gcp'

/**
 * Service Usage v1 on the Floci-GCP runtime, verified against `floci/floci-gcp` 0.16.0
 * (docs/services/service-usage.md on main):
 *
 *   list     GET  /v1/projects/{p}/services?filter=state:ENABLED|state:DISABLED&pageSize=&pageToken=
 *   get      GET  /v1/projects/{p}/services/{service}          -> DISABLED for any name it has not tracked
 *   enable   POST /v1/projects/{p}/services/{service}:enable    -> an Operation that is already done
 *   disable  POST /v1/projects/{p}/services/{service}:disable   -> 400 FAILED_PRECONDITION when not enabled
 *
 * The list holds only the services the runtime has tracked (and, with enforcement on, its
 * default-enabled set), and `config` carries only the
 * name, so a title is shown when the runtime sends one and never made up. Everything is
 * scoped to the runtime's default project.
 */
const PAGE_SIZE = 200
const MAX_PAGES = 100
const JSON_HEADERS = {'content-type': 'application/json'}

interface GcpService {
    name?: string
    parent?: string
    state?: string
    config?: {name?: string; title?: string}
}

interface GcpServiceList {
    services?: GcpService[]
    nextPageToken?: string
}

interface GcpOperation {
    done?: boolean
    error?: {message?: string}
}

export class GcpServiceUsageAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'serviceusage' as const

    constructor(private readonly client: GcpRuntimeClient = gcp) {}

    schema(): ServiceSchema {
        return gcpServiceUsageSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const state = query.filters?.state?.trim()
        if (state && !(GCP_SERVICE_STATES as readonly string[]).includes(state)) {
            throw new ValidationError(`state must be one of ${GCP_SERVICE_STATES.join(', ')}`)
        }
        const resources = (await this.listAll(state ? `state:${state}` : undefined)).map((service) => toResource(service, this.client.project))

        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const name = serviceName(id)
        const service = await this.client.json<GcpService>(this.servicePath(name), {}, {emptyOnNotFound: true})
        return service ? toResource(service, this.client.project) : null
    }

    /** Enabling is what creating means here: the API is named, not made. */
    async create(input: CreateResourceInput): Promise<CloudResource> {
        return this.setState(serviceName(input.values.service), 'ENABLED')
    }

    async update(id: string, input: UpdateResourceInput): Promise<CloudResource> {
        const state = typeof input.values.state === 'string' ? input.values.state.trim() : ''
        if (!(GCP_SERVICE_STATES as readonly string[]).includes(state)) {
            throw new ValidationError(`state must be one of ${GCP_SERVICE_STATES.join(', ')}`)
        }
        return this.setState(serviceName(id), state as (typeof GCP_SERVICE_STATES)[number])
    }

    /** An API is not made or removed, only enabled or disabled, so there is nothing to delete. */
    async delete(): Promise<void> {
        throw new NotSupportedError('An API is disabled with its state, not deleted')
    }

    /** An API already in the wanted state is left alone: the runtime refuses to disable one that is not enabled. */
    private async setState(name: string, state: (typeof GCP_SERVICE_STATES)[number]): Promise<CloudResource> {
        const current = await this.get(name)
        if (current?.status === state) return current

        const verb = state === 'ENABLED' ? 'enable' : 'disable'
        const operation = await this.client.json<GcpOperation>(`${this.servicePath(name)}:${verb}`, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: '{}',
        })
        if (operation?.error) throw new RuntimeError(`GCP runtime could not ${verb} ${name}: ${operation.error.message ?? 'unknown error'}`)

        const updated = await this.get(name)
        if (!updated) throw new RuntimeError(`${name} was ${verb}d but could not be read back`)
        return updated
    }

    private servicePath(name: string): string {
        return `/v1/projects/${encodeURIComponent(this.client.project)}/services/${encodeURIComponent(name)}`
    }

    private async listAll(filter?: string): Promise<GcpService[]> {
        const services: GcpService[] = []
        const seen = new Set<string>()
        let pageToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page += 1) {
            const params = new URLSearchParams({pageSize: String(PAGE_SIZE)})
            if (filter) params.set('filter', filter)
            if (pageToken) params.set('pageToken', pageToken)
            const body: GcpServiceList | null = await this.client.json<GcpServiceList>(
                `/v1/projects/${encodeURIComponent(this.client.project)}/services?${params.toString()}`,
            )
            services.push(...(body?.services ?? []))
            pageToken = body?.nextPageToken
            if (!pageToken) return services
            if (seen.has(pageToken)) throw new RuntimeError('GCP runtime returned a pagination loop')
            seen.add(pageToken)
        }
        throw new RuntimeError('GCP runtime returned too many pages of services')
    }
}

function toResource(service: GcpService, project: string): CloudResource {
    const name = service.config?.name ?? (service.name ?? '').split('/').pop() ?? ''
    return {
        id: name,
        name,
        cloud: 'gcp',
        service: 'serviceusage',
        type: 'api',
        region: null,
        // Service Usage records no enable time, and inventing one would be fake data.
        createdAt: null,
        status: service.state ?? null,
        metadata: {
            provider: 'gcp',
            resourceName: service.name,
            parent: service.parent,
            project,
            title: service.config?.title ?? null,
        },
    }
}

function serviceName(value: unknown): string {
    const name = typeof value === 'string' ? value.trim() : ''
    if (!name) throw new ValidationError('service is required')
    if (!new RegExp(GCP_SERVICE_NAME_PATTERN).test(name) || name.length > 253) {
        throw new ValidationError(`service name is invalid. ${GCP_SERVICE_NAME_MESSAGE}`)
    }
    return name
}

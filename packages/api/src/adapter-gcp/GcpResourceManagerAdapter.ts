import {ConflictError, NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    GCP_PROJECT_ID_MESSAGE,
    GCP_PROJECT_ID_PATTERN,
    GCP_PROJECT_NAME_MESSAGE,
    GCP_PROJECT_NAME_PATTERN,
    GCP_PROJECT_PARENT_TYPES,
    GCP_PROJECT_STATES,
    gcpResourceManagerSchema,
} from '../cloud-spi/organizationsSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {gcp, type GcpRuntimeClient} from '../gcp'

/**
 * Cloud Resource Manager v1 projects on the Floci-GCP runtime, verified against
 * `floci/floci-gcp` (docs/services/resource-manager.md on main):
 *
 *   list      GET    /v1/projects?filter=&pageSize=&pageToken=
 *   create    POST   /v1/projects                     -> an Operation that is already done, 409 when the id exists
 *   delete    DELETE /v1/projects/{id}                -> {}, the project becomes DELETE_REQUESTED
 *   recover   POST   /v1/projects/{id}:undelete       -> {}, needs a JSON content type
 *
 * The runtime registers any project id a request names, so a GET or DELETE of an id
 * nobody created answers 200 and adds a ghost project to the list. Every lookup here
 * therefore goes through the list filter, which only reads, and a missing project is
 * reported as missing instead of being conjured.
 */
const BASE = '/v1/projects'
const PAGE_SIZE = 100
const MAX_PAGES = 100
const LABEL_KEY = /^[a-z][a-z0-9_-]{0,62}$/
const LABEL_VALUE = /^[a-z0-9_-]{0,63}$/
const MAX_LABELS = 64

interface GcpProject {
    projectNumber?: string
    projectId?: string
    lifecycleState?: string
    name?: string
    createTime?: string
    labels?: Record<string, string>
    parent?: {type?: string; id?: string}
}

interface GcpProjectList {
    projects?: GcpProject[]
    nextPageToken?: string
}

interface GcpOperation {
    done?: boolean
    response?: GcpProject
    error?: {message?: string}
}

export class GcpResourceManagerAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'organizations' as const

    constructor(private readonly client: GcpRuntimeClient = gcp) {}

    schema(): ServiceSchema {
        return gcpResourceManagerSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const state = query.filters?.state?.trim()
        if (state && !(GCP_PROJECT_STATES as readonly string[]).includes(state)) {
            throw new ValidationError(`state must be one of ${GCP_PROJECT_STATES.join(', ')}`)
        }
        const resources = (await this.listAll(state ? `lifecycleState:${state}` : undefined)).map((project) => this.toResource(project))
        const search = query.search?.trim().toLowerCase()
        return search
            ? resources.filter((resource) =>
                [resource.name, resource.id, String(resource.metadata.projectNumber ?? '')].some((text) => text.toLowerCase().includes(search)))
            : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const project = await this.find(id)
        return project ? this.toResource(project) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const projectId = requiredString(input.values.projectId, 'projectId')
        if (!new RegExp(GCP_PROJECT_ID_PATTERN).test(projectId)) {
            throw new ValidationError(`projectId is invalid. ${GCP_PROJECT_ID_MESSAGE}`)
        }
        const name = optionalString(input.values.name, 'name')
        if (name && !new RegExp(GCP_PROJECT_NAME_PATTERN).test(name)) {
            throw new ValidationError(`name is invalid. ${GCP_PROJECT_NAME_MESSAGE}`)
        }
        const labels = parseLabels(input.values.labels)
        const parent = parseParent(input.values.parentType, input.values.parentId)

        // The runtime adopts a project it only registered implicitly, the default one included, and
        // replaces its name, labels and parent, so a listed id is refused here. The runtime's own 409
        // still covers an id created in between.
        if (await this.find(projectId)) throw new ConflictError(`Project ${projectId} already exists`)

        const operation = await this.client.json<GcpOperation>(BASE, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                projectId,
                ...(name ? {name} : {}),
                ...(labels ? {labels} : {}),
                ...(parent ? {parent} : {}),
            }),
        })
        if (operation?.error) throw new RuntimeError(`GCP runtime could not create project ${projectId}: ${operation.error.message ?? 'unknown error'}`)

        const created = operation?.response?.projectId ? operation.response : await this.find(projectId)
        if (!created) throw new RuntimeError(`${projectId} was created but could not be read back`)
        return this.toResource(created)
    }

    async delete(id: string): Promise<void> {
        const projectId = requiredString(id, 'id')
        if (projectId === this.client.project) throw new ValidationError('The default project cannot be deleted here.')
        if (!(await this.find(projectId))) throw new NotFoundError(`Project ${projectId} not found`)

        await this.client.fetch(`${BASE}/${encodeURIComponent(projectId)}`, {method: 'DELETE'})
    }

    async recover(id: string): Promise<CloudResource> {
        const projectId = requiredString(id, 'id')
        const project = await this.find(projectId)
        if (!project) throw new NotFoundError(`Project ${projectId} not found`)
        if (project.lifecycleState !== 'DELETE_REQUESTED') {
            throw new ConflictError(`Project ${projectId} is ${project.lifecycleState ?? 'not pending deletion'}: only a project with a delete requested can be recovered.`)
        }

        // Without a JSON content type the runtime answers 415.
        await this.client.fetch(`${BASE}/${encodeURIComponent(projectId)}:undelete`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: '{}',
        })

        const recovered = await this.find(projectId)
        if (!recovered) throw new RuntimeError(`Project ${projectId} was recovered but could not be read back`)
        return this.toResource(recovered)
    }

    /** Reads only: the list filter never registers an id, unlike a GET of the project. */
    private async find(id: string): Promise<GcpProject | null> {
        const projectId = id.trim()
        if (!projectId || !/^[a-z0-9-]+$/.test(projectId)) return null
        const matches = await this.listAll(`id:${projectId}`)
        return matches.find((project) => project.projectId === projectId) ?? null
    }

    private async listAll(filter?: string): Promise<GcpProject[]> {
        const projects: GcpProject[] = []
        const seen = new Set<string>()
        let pageToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page += 1) {
            const params = new URLSearchParams({pageSize: String(PAGE_SIZE)})
            if (filter) params.set('filter', filter)
            if (pageToken) params.set('pageToken', pageToken)
            const body: GcpProjectList | null = await this.client.json<GcpProjectList>(`${BASE}?${params.toString()}`)
            projects.push(...(body?.projects ?? []))
            pageToken = body?.nextPageToken
            if (!pageToken) return projects
            if (seen.has(pageToken)) throw new RuntimeError('GCP runtime returned a pagination loop')
            seen.add(pageToken)
        }
        throw new RuntimeError('GCP runtime returned too many pages of projects')
    }

    private toResource(project: GcpProject): CloudResource {
        const projectId = project.projectId ?? ''
        const state = project.lifecycleState ?? null
        const labels = Object.entries(project.labels ?? {}).map(([key, value]) => `${key}=${value}`)
        const unavailable = projectId === this.client.project
            ? 'The default project cannot be deleted here.'
            : state === 'DELETE_REQUESTED'
                ? 'Deletion is already requested. Recover the project to use it again.'
                : undefined
        return {
            id: projectId,
            name: project.name || projectId,
            cloud: 'gcp',
            service: 'organizations',
            type: 'project',
            region: null,
            createdAt: project.createTime ?? null,
            status: state,
            ...(unavailable ? {unavailableActions: {delete: unavailable}} : {}),
            metadata: {
                provider: 'gcp',
                projectId,
                projectNumber: project.projectNumber,
                parent: project.parent?.type && project.parent.id ? `${project.parent.type}/${project.parent.id}` : undefined,
                labels: labels.length ? labels : undefined,
            },
        }
    }
}

function parseLabels(value: unknown): Record<string, string> | undefined {
    if (value === undefined || value === null || value === '') return undefined
    if (typeof value !== 'string') throw new ValidationError('labels must be text with one key=value per line')

    const labels: Record<string, string> = {}
    for (const line of value.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)) {
        const separator = line.indexOf('=')
        const key = separator < 0 ? line : line.slice(0, separator).trim()
        const labelValue = separator < 0 ? '' : line.slice(separator + 1).trim()
        if (!LABEL_KEY.test(key)) throw new ValidationError(`label key "${key}" is invalid. Use lowercase letters, digits, hyphens and underscores, starting with a letter.`)
        if (!LABEL_VALUE.test(labelValue)) throw new ValidationError(`label value for "${key}" is invalid. Use up to 63 lowercase letters, digits, hyphens and underscores.`)
        if (Object.hasOwn(labels, key)) throw new ValidationError(`label key "${key}" is repeated`)
        labels[key] = labelValue
    }
    const count = Object.keys(labels).length
    if (count > MAX_LABELS) throw new ValidationError(`a project holds at most ${MAX_LABELS} labels`)
    return count ? labels : undefined
}

function parseParent(type: unknown, id: unknown): {type: string; id: string} | undefined {
    const parentType = optionalString(type, 'parentType')
    if (!parentType || parentType === 'none') return undefined
    if (!(GCP_PROJECT_PARENT_TYPES as readonly string[]).includes(parentType)) {
        throw new ValidationError(`parentType must be one of ${GCP_PROJECT_PARENT_TYPES.join(', ')}`)
    }
    const parentId = requiredString(id, 'parentId')
    if (!/^[0-9]{1,30}$/.test(parentId)) throw new ValidationError('parentId must be the numeric ID of the organization or folder')
    return {type: parentType, id: parentId}
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    return requiredString(value, field)
}

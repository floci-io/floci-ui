import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {GCP_QUEUE_ID_PATTERN, gcpCloudTasksSchema} from '../cloud-spi/tasksSchema'
import {gcp, type GcpRuntimeClient} from '../gcp'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
    UpdateResourceInput,
} from '../cloud-spi/types'

/**
 * Cloud Tasks queues through Floci-GCP, verified against
 * `floci/floci-gcp` latest on 2026-12-16:
 *
 *   list/create GET|POST /v2/projects/{p}/locations/{l}/queues
 *   get/delete  GET|DELETE .../queues/{id}
 *   actions     POST .../queues/{id}:pause | :resume | :purge
 *   tasks       GET  .../queues/{id}/tasks
 *
 * A task read returns its HTTP request with headers and body, which can carry
 * credentials, so only the method, the URL without credentials or query, and
 * the timings reach a resource.
 */

const QUEUE_ID = new RegExp(GCP_QUEUE_ID_PATTERN)
/** Bound on page hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
const STATES = ['running', 'paused'] as const

interface Queue {
    name?: string
    state?: string
    purgeTime?: string
    rateLimits?: {maxDispatchesPerSecond?: number; maxBurstSize?: number; maxConcurrentDispatches?: number}
    retryConfig?: {maxAttempts?: number; minBackoff?: string; maxBackoff?: string; maxDoublings?: number}
}

interface Task {
    name?: string
    scheduleTime?: string
    createTime?: string
    dispatchCount?: number
    responseCount?: number
    httpRequest?: {url?: string; httpMethod?: string}
    appEngineHttpRequest?: {relativeUri?: string; httpMethod?: string}
}

interface Page {
    queues?: Queue[]
    tasks?: Task[]
    nextPageToken?: string
}

export class GcpCloudTasksAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'tasks' as const

    constructor(private readonly client: GcpRuntimeClient = gcp) {}

    schema(): ServiceSchema {
        return gcpCloudTasksSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const queues = await this.pages(this.queuesPath(), (page) => page.queues ?? [])
        const resources = queues.map(toResource)
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const path = this.queuePath(id)
        const queue = await this.client.json<Queue>(path, {}, {emptyOnNotFound: true})
        if (!queue) return null
        const resource = toResource(queue)
        const tasks = await this.pages(`${path}/tasks`, (page) => page.tasks ?? [])
        resource.metadata.tasks = tasks.map(toTask)
        resource.metadata.pendingTaskCount = tasks.length
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const id = queueIdOf(values.name)
        const perSecond = limitOf(values.maxDispatchesPerSecond, 'maxDispatchesPerSecond', 500, false)
        const concurrent = limitOf(values.maxConcurrentDispatches, 'maxConcurrentDispatches', 5000, true)
        const rateLimits = {
            ...(perSecond !== undefined ? {maxDispatchesPerSecond: perSecond} : {}),
            ...(concurrent !== undefined ? {maxConcurrentDispatches: concurrent} : {}),
        }

        const queue = await this.client.json<Queue>(this.queuesPath(), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                name: `projects/${this.client.project}/locations/${this.client.location}/queues/${id}`,
                ...(Object.keys(rateLimits).length > 0 ? {rateLimits} : {}),
            }),
        })
        if (!queue?.name) throw new RuntimeError('Cloud Tasks returned no queue')
        return toResource(queue)
    }

    async update(id: string, input: UpdateResourceInput): Promise<CloudResource> {
        const path = this.queuePath(id)
        const state = input.values.state
        if (typeof state !== 'string' || !(STATES as readonly string[]).includes(state)) {
            throw new ValidationError(`state must be one of ${STATES.join(', ')}`)
        }
        const queue = await this.queueAction(path, state === 'paused' ? 'pause' : 'resume')
        if (!queue?.name) throw new RuntimeError('Cloud Tasks returned no queue')
        return toResource(queue)
    }

    async purgeQueue(id: string): Promise<void> {
        await this.queueAction(this.queuePath(id), 'purge')
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(this.queuePath(id), {method: 'DELETE'})
    }

    private queueAction(path: string, action: 'pause' | 'resume' | 'purge'): Promise<Queue | null> {
        return this.client.json<Queue>(`${path}:${action}`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: '{}',
        })
    }

    private queuesPath(): string {
        return `/v2/projects/${encodeURIComponent(this.client.project)}/locations/${encodeURIComponent(this.client.location)}/queues`
    }

    private queuePath(id: string): string {
        return `${this.queuesPath()}/${encodeURIComponent(queueIdOf(id))}`
    }

    private async pages<T>(path: string, itemsOf: (page: Page) => T[]): Promise<T[]> {
        const items: T[] = []
        let token: string | undefined
        for (let hop = 0; ; hop += 1) {
            if (hop === MAX_PAGES) throw new RuntimeError(`Cloud Tasks kept returning pages after ${MAX_PAGES}; refusing a partial list`)
            const page = await this.client.json<Page>(token ? `${path}?pageToken=${encodeURIComponent(token)}` : path)
            items.push(...itemsOf(page ?? {}))
            token = page?.nextPageToken || undefined
            if (!token) return items
        }
    }
}

function toResource(queue: Queue): CloudResource {
    const name = shortName(queue.name ?? '')
    const state = queue.state?.toLowerCase() ?? null
    return {
        id: name,
        name,
        cloud: 'gcp',
        service: 'tasks',
        type: 'queue',
        region: queue.name?.match(/locations\/([^/]+)/)?.[1] ?? null,
        createdAt: null,
        status: queue.state ?? null,
        metadata: {
            resourceName: queue.name,
            state,
            maxDispatchesPerSecond: queue.rateLimits?.maxDispatchesPerSecond ?? null,
            maxBurstSize: queue.rateLimits?.maxBurstSize ?? null,
            maxConcurrentDispatches: queue.rateLimits?.maxConcurrentDispatches ?? null,
            maxAttempts: queue.retryConfig?.maxAttempts ?? null,
            minBackoff: queue.retryConfig?.minBackoff ?? null,
            maxBackoff: queue.retryConfig?.maxBackoff ?? null,
            purgeTime: queue.purgeTime ?? null,
        },
    }
}

function toTask(task: Task): Record<string, unknown> {
    return {
        id: shortName(task.name ?? ''),
        method: task.httpRequest?.httpMethod ?? task.appEngineHttpRequest?.httpMethod ?? null,
        url: task.httpRequest ? safeUrl(task.httpRequest.url) : safePath(task.appEngineHttpRequest?.relativeUri),
        scheduleTime: task.scheduleTime ?? null,
        createTime: task.createTime ?? null,
        dispatchCount: task.dispatchCount ?? 0,
        responseCount: task.responseCount ?? 0,
    }
}

/** An App Engine task has a path on its own service, and its query can carry a token: only the path is shown. */
function safePath(relativeUri: string | undefined): string | null {
    const path = relativeUri?.split(/[?#]/)[0]
    return path || null
}

/** A task URL can carry a user, a password or a signed query: none of them is shown. */
function safeUrl(url: string | undefined): string | null {
    if (!url) return null
    try {
        const parsed = new URL(url)
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
    } catch {
        return null
    }
}

function shortName(resourceName: string): string {
    return resourceName.split('/').pop() ?? resourceName
}

function queueIdOf(value: unknown): string {
    const id = typeof value === 'string' ? value.trim() : ''
    if (!QUEUE_ID.test(id)) throw new ValidationError('A queue name is 1-100 letters, digits or hyphens')
    return id
}

function limitOf(value: unknown, field: string, max: number, whole: boolean): number | undefined {
    const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
    if (!raw) return undefined
    const limit = Number(raw)
    const shape = whole ? /^[0-9]+$/ : /^[0-9]+(\.[0-9]+)?$/
    if (!shape.test(raw) || limit <= 0 || limit > max) {
        throw new ValidationError(`${field} must be ${whole ? 'a whole number' : 'a number'} above 0 and at most ${max}`)
    }
    return limit
}

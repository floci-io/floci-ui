import {Hono} from 'hono'
import type {HonoRequest, MiddlewareHandler} from 'hono'
import {clampLimit} from '../cloud-spi/childCollections'
import {isDatabaseInsightsPath} from '../cloud-spi/databaseInsights'
import {CloudError, toHttpError, ValidationError} from '../cloud-spi/errors'
import type {CloudProvider} from '../cloud-spi/types'
import {isPolicyRemoval} from '../cloud-spi/keyPolicy'
import {ACCOUNT_HEADER, REGION_HEADER} from './clouds'
import type {McpChange} from '../mcp/server'
import {
    activityLog,
    ActivityLog,
    type ActivityFilter,
    type ActivityStatus,
} from '../service/activityLog'

/**
 * The activity feed records what the console API *changes*, so only mutating
 * methods are interesting: reads would bury the feed in list calls. Everything
 * the console does passes through here (generic SPI routes and the legacy
 * AWS-only routes alike), which is also why one mounted middleware is enough
 * rather than a call site in every adapter.
 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const BROWSER_USER_AGENT = /mozilla|chrome|firefox|safari|electron|webkit/i

/**
 * Legacy per-service routes predate `/api/clouds` and are AWS only. The feed
 * stores the catalog key so one service filter covers both shapes.
 */
const LEGACY_SERVICES: Record<string, string> = {
    ec2: 'compute',
    eks: 'k8s',
}

/** POST actions that mean something other than "created a resource". */
const ACTION_LABELS: Record<string, string> = {
    tags: 'Tag',
}

/**
 * Path segments below a resource that address something inside it. The
 * operation names that thing ("Delete message"), so a change to a child never
 * reads as a change to the resource that holds it.
 */
const CHILD_NOUNS: Record<string, string> = {
    object: 'object',
    messages: 'message',
    'stream-messages': 'message',
    containers: 'container',
    collections: 'collection',
    items: 'item',
    nodegroups: 'node group',
    'fargate-profiles': 'Fargate profile',
    environments: 'environment',
    'configuration-profiles': 'configuration profile',
    'hosted-configuration-versions': 'configuration version',
    deployments: 'deployment',
    triggers: 'trigger',
    tags: 'tags',
    attributes: 'attributes',
    ingress: 'ingress rule',
    egress: 'egress rule',
    routes: 'route',
    associations: 'association',
    image: 'image',
}

/**
 * POST actions that are operations on an existing resource, not a create.
 *
 * <p>The action is the last segment of the path, so a segment here names an
 * operation for every cloud and service. The comment above an entry says what
 * the route it was written for does, not what the segment may mean elsewhere.
 */
const ACTION_VERBS = new Set([
    'start', 'stop', 'reboot', 'invoke', 'terminate',
    'encrypt', 'decrypt', 'sign', 'verify', 'rotate',
    'recover', 'purge', 'purge-deleted', 'cancel-deletion', 'empty',
    'attach', 'detach', 'associate', 'disassociate',
    'authorize', 'authorize-egress', 'revoke', 'revoke-egress',
    'modify-attribute', 'release', 'deregister',
    // The payment cryptography routes: the key is changed, not created.
    'usage',
    'policy',
    'replication',
    // The export reads the material out of the key. Without it here, the
    // segment would read as a child being created and the row would be
    // recorded as a creation.
    'export',
])

const CLOUD_PROVIDERS = new Set(['aws', 'azure', 'gcp', 'oci'])

export interface ResourceRequest {
    cloud: CloudProvider | null
    service: string | null
    operation: string
    resourceId: string | null
    action: string | null
    /** The collection below the resource the operation acted on, if any. */
    child: string | null
    /** Ids below the resource on the way to the child acted on, outermost first. */
    childPath: string[]
}

/**
 * Maps a console path to the facts the feed shows. Returns null for anything
 * that is not a resource operation: reads, non-resource endpoints, and paths
 * the console does not serve.
 *
 * Notably, some reads are POSTs (credentials travel in the body: SQL queries,
 * Cosmos queries, Logs Insights). Recording them would label a query as a
 * create, so they are skipped rather than mislabelled.
 */
export function describeRequest(method: string, path: string, insightsAction?: string): ResourceRequest | null {
    if (!MUTATING_METHODS.has(method)) return null

    const parts = path.split('/').filter(Boolean).map(decodeSegment)
    let service: string
    let cloud: CloudProvider | null = null
    let rest: string[]

    if (parts[0] === 'api' && parts[1] === 'clouds' && parts[3] === 'services') {
        cloud = isCloudProvider(parts[2]) ? (parts[2] as CloudProvider) : null
        service = parts[4]
        rest = parts.slice(5)
        if (!service) return null
    } else if (parts[0] === 'api' && LEGACY_SERVICES[parts[1]]) {
        cloud = 'aws'
        service = LEGACY_SERVICES[parts[1]]
        rest = parts.slice(2)
    } else {
        return null
    }

    if (isDatabaseInsightsPath(path)) {
        if (method !== 'POST' || insightsAction !== 'createReport') return null
        return {
            cloud,
            service,
            operation: 'Create analysis report',
            resourceId: rest[1],
            action: insightsAction,
            child: 'analysis-reports',
            childPath: [],
        }
    }
    if (isReadPost(method, rest)) return null

    let resourceId: string | null = null
    let action: string | null = null
    let below: string[] = []
    if (rest[0] === 'resources') {
        resourceId = rest[1] ?? null
        below = rest.slice(2)
    } else if (rest.length >= 2) {
        // Legacy shape: /instances/:id[/action], or a child route without a
        // `resources` segment. With one segment there is no resource yet.
        resourceId = rest[1]
        below = rest.slice(2)
    } else if (rest.length === 1) {
        action = rest[0]
    }
    action = below[0] ?? action

    const child = childOf(below)
    return {
        cloud,
        service,
        operation: child
            ? childOperationFor(method, child.collection, child.nested)
            : operationFor(method, action, resourceId !== null),
        resourceId,
        action,
        child: child?.collection ?? null,
        childPath: child?.ids ?? [],
    }
}

/**
 * Reads the child a route addresses below its resource: collection and id
 * segments alternate (`containers/:cid/items/:itemId`), and the last
 * collection is what the operation acted on. Null when the segment below the
 * resource is a verb on the resource itself (start, rotate, ...).
 */
function childOf(below: string[]): {collection: string; ids: string[]; nested: string | null} | null {
    const first = below[0]
    if (!first || !CHILD_NOUNS[first]) return null
    // `object/copy` is a verb on the object, not an object named "copy".
    if (first === 'object') return {collection: 'object', ids: [], nested: below[1] ?? null}

    let collection = first
    const ids: string[] = []
    for (let index = 0; index < below.length; index += 2) {
        collection = below[index]
        const id = below[index + 1]
        if (id !== undefined) ids.push(id)
    }
    return {collection, ids, nested: null}
}

function childOperationFor(method: string, collection: string, nested: string | null): string {
    if (method === 'POST' && ACTION_LABELS[collection]) return ACTION_LABELS[collection]
    const noun = CHILD_NOUNS[collection] ?? humanize(collection).toLowerCase()
    return `${childVerbFor(method, collection, nested)} ${noun}`
}

function childVerbFor(method: string, collection: string, nested: string | null): string {
    if (method === 'DELETE') return 'Delete'
    if (method === 'PUT' && collection === 'object') return 'Upload'
    if (method === 'PUT' || method === 'PATCH') return 'Update'
    if (collection === 'object' && nested === 'copy') return 'Copy'
    if (collection === 'messages' || collection === 'stream-messages') return 'Send'
    return 'Create'
}

function isCloudProvider(value: string | undefined): boolean {
    return typeof value === 'string' && CLOUD_PROVIDERS.has(value)
}

/**
 * `POST .../sql/databases` and a POST whose last segment is `query` or
 * `key-query` read state; they do not change it. Only POST counts, and it must
 * be the whole segment: a DELETE of a resource whose name merely ends in
 * `-query` is a real delete.
 */
function isReadPost(method: string, rest: string[]): boolean {
    if (method !== 'POST') return false
    const last = rest[rest.length - 1]
    if (!last) return false
    if (last === 'query' || last === 'key-query') return true
    return rest[rest.length - 2] === 'sql' && (last === 'databases' || last === 'tables')
}

function operationFor(method: string, action: string | null, hasResourceId: boolean): string {
    if (method === 'DELETE') return action === 'inbox' ? 'Clear' : 'Delete'
    // A secret value write stores a new version rather than editing the secret.
    if (method === 'PUT' && action === 'value') return 'New version'
    if (method === 'PUT' || method === 'PATCH') return 'Update'
    // POST from here on.
    if (!action) return hasResourceId ? 'Update' : 'Create'
    if (action.startsWith('create')) return 'Create'
    const labeled = ACTION_LABELS[action]
    if (labeled) return labeled
    if (ACTION_VERBS.has(action)) return humanize(action)
    // A trailing segment that is not a known verb is the plural child being
    // created: environments, triggers, nodegroups, snapshots, and friends.
    return 'Create'
}

function humanize(action: string): string {
    const words = action.replace(/-/g, ' ')
    return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Ids that are paths (`/team/db-url`) travel percent-encoded in one segment.
 * The segment is split first and decoded once, so an encoded slash stays part
 * of the id; encoding that does not decode is kept as it came.
 */
function decodeSegment(segment: string): string {
    try {
        return decodeURIComponent(segment)
    } catch {
        return segment
    }
}

interface KnownResource {
    type: string
    name: string | null
}

const MAX_KNOWN_RESOURCES = 1000

/**
 * A create or update answers with the resource's type and name, but a delete or
 * a verb on the resource answers with neither, so its row would name the bare
 * id with no type. Every resource the recorder has seen answered for is
 * remembered by id, and a later row on it records the same type and name.
 */
function withKnownResource(
    known: Map<string, KnownResource>,
    described: ResourceRequest,
    method: string,
    statusCode: number,
    body: Record<string, unknown> | null,
    scope: string,
): Record<string, unknown> | null {
    const {action} = described
    // Tags belong to the resource itself, so their row names it like a verb's row does.
    if (action !== null && action !== 'tags' && !ACTION_VERBS.has(action)) return body
    const id = described.resourceId ?? stringField(body, 'id')
    if (id === null) return body
    // Ids repeat across accounts and regions, which each request selects.
    const key = `${scope}:${described.cloud}:${described.service}:${id}`

    const type = stringField(body, 'type')
    if (type) {
        known.delete(key)
        known.set(key, {type, name: stringField(body, 'name')})
        if (known.size > MAX_KNOWN_RESOURCES) known.delete(known.keys().next().value as string)
        return body
    }

    const remembered = known.get(key)
    if (!remembered) return body
    if (method === 'DELETE' && statusCode < 400) known.delete(key)
    return {
        ...body,
        type: remembered.type,
        name: stringField(body, 'name') ?? remembered.name,
    }
}

/**
 * Source of the call, best effort from the caller's user agent. Everything
 * reaching this middleware came in over HTTP, so the console's own browser
 * requests and a script talking to the API are distinguishable; traffic that
 * goes straight to the emulator never reaches the console at all (see the
 * issue thread for why a durable cross-client feed lives with CloudTrail).
 */
function sourceFor(userAgent: string): string {
    const ua = userAgent.toLowerCase()
    if (ua.includes('aws-cli')) return 'AWS CLI'
    if (ua.includes('terraform') || ua.includes('opentofu')) return 'Terraform/OpenTofu'
    if (BROWSER_USER_AGENT.test(ua)) return 'Floci UI'
    return 'API client'
}

/** The source an agent's changes through the console's MCP route are recorded under. */
export const MCP_SOURCE = 'AI agent (MCP)'

/**
 * Records what an agent changes through the console's `/api/mcp`. Every MCP
 * call is one POST to that path, so the request recorder below cannot tell
 * what it did; the MCP server reports each change itself.
 */
export function mcpChangeRecorder(log: ActivityLog = activityLog, path = '/api/mcp'): (change: McpChange) => void {
    return (change) => {
        log.record({...change, source: MCP_SOURCE, httpMethod: 'POST', path})
    }
}

/**
 * Records every mutating request the console API serves into the shared feed.
 * Mounted once under `/api/*` so the generic SPI routes and the legacy routes
 * are both covered without touching either.
 */
export function activityRecorder(log: ActivityLog = activityLog): MiddlewareHandler {
    const known = new Map<string, KnownResource>()
    return async (c, next) => {
        if (!MUTATING_METHODS.has(c.req.method)) return next()

        // A handler failure may surface as a thrown error (mapped by an app-level
        // `onError` outside this middleware) or already as a response, depending
        // on where the error handler sits. Record both shapes as one failure.
        let thrown: {error: unknown} | null = null
        try {
            await next()
        } catch (error) {
            thrown = {error}
        }

        // Insights multiplexes reads and report creation. The handler already parsed this body.
        const insightsAction = isDatabaseInsightsPath(c.req.path)
            ? (await c.req.json<{action?: string}>().catch(() => null))?.action
            : undefined
        const described = describeRequest(c.req.method, c.req.path, insightsAction)
        if (described) {
            const response = thrown === null ? c.res : null
            const statusCode = thrown !== null
                ? (thrown.error instanceof CloudError ? toHttpError(thrown.error).status : 500)
                : c.res.status
            const answered = response ? await readJsonObject(response) : null
            const scope = [
                c.req.header(ACCOUNT_HEADER) ?? c.req.query('account') ?? '',
                c.req.header(REGION_HEADER) ?? c.req.query('region') ?? '',
            ].join('/')
            const body = withKnownResource(known, described, c.req.method, statusCode, answered, scope)
            log.record({
                cloud: described.cloud,
                service: described.service,
                operation: await policyOperation(described, c.req),
                resourceType: stringField(body, 'type'),
                resourceName: resourceNameFor(described, c.req.query(), body, await copyTarget(described, c.req)),
                status: statusCode < 400 ? 'success' : 'failed',
                statusCode,
                source: sourceFor(c.req.header('user-agent') ?? ''),
                httpMethod: c.req.method,
                path: c.req.path,
                detail: failureDetail(thrown?.error, statusCode, body),
            })
        }

        if (thrown !== null) throw thrown.error
    }
}

/**
 * One rule for every row: the resource the route addresses, then the path down
 * to the child the operation acted on (`bucket/key`, `database/container`).
 * A child without a name of its own, such as a queue message, leaves the
 * resource alone.
 */
function resourceNameFor(
    described: ResourceRequest,
    query: Record<string, string>,
    body: Record<string, unknown> | null,
    copied: string | null,
): string | null {
    const named = stringField(body, 'name') ?? stringField(body, 'id')
    const {resourceId, child, childPath, operation} = described
    if (resourceId === null) return named
    if (copied) return copied
    // Tags have no name of their own: their row names the resource they belong to.
    if (child === null || (child === 'tags' && childPath.length === 0)) return named ?? resourceId

    const path = [resourceId, ...childPath]
    // Object routes name their key in the query string, not the path.
    if (child === 'object' && query.key) path.push(query.key)
    else if (operation.startsWith('Create ')) {
        // Reports and deployments return a specific identifier for the child.
        const childId = child === 'analysis-reports' ? stringField(body, 'reportId') : numberField(body, 'deploymentNumber')
        const created = named ?? childId
        if (created) path.push(created)
    }
    return path.join('/')
}

/** An object copy names its destination in the request body. */
async function copyTarget(described: ResourceRequest, req: HonoRequest): Promise<string | null> {
    if (described.operation !== 'Copy object' || described.resourceId === null) return null
    try {
        // The handler has already parsed the body; Hono serves it from its cache.
        const parsed: unknown = await req.json()
        if (!parsed || typeof parsed !== 'object') return null
        const {destKey, destResourceId} = parsed as Record<string, unknown>
        if (typeof destKey !== 'string' || !destKey) return null
        const bucket = typeof destResourceId === 'string' && destResourceId ? destResourceId : described.resourceId
        return `${bucket}/${destKey}`
    } catch {
        return null
    }
}

/**
 * The operation the recorder records for a policy.
 *
 * <p>The policy of a key is put and taken away by the same route, so the path
 * alone cannot tell the two apart. The request body carries the difference: an
 * empty policy and an explicit null are the two ways it says the policy is
 * gone, and a removal takes away another account's access to the key, so the
 * feed says which of the two happened.
 */
async function policyOperation(described: ResourceRequest, req: HonoRequest): Promise<string> {
    if (described.operation !== 'Policy') return described.operation
    try {
        // The handler has already parsed the body; Hono serves it from its cache.
        const parsed: unknown = await req.json()
        if (!parsed || typeof parsed !== 'object') return described.operation
        const {policy} = parsed as Record<string, unknown>
        if (isPolicyRemoval(policy)) return 'Remove policy'
    } catch {
        // The body is not there, so the operation stays what the path says.
    }
    return described.operation
}

function failureDetail(error: unknown, statusCode: number, body: Record<string, unknown> | null): string | null {
    if (error instanceof CloudError) {
        const {body: errorBody} = toHttpError(error)
        return errorBody.detail ?? errorBody.message ?? null
    }
    if (error instanceof Error && error.message) return error.message
    if (statusCode >= 400) return bodyDetail(body)
    return null
}

function bodyDetail(body: Record<string, unknown> | null): string | null {
    return stringField(body, 'detail') ?? stringField(body, 'message') ?? stringField(body, 'error')
}

function numberField(body: Record<string, unknown> | null, field: string): string | null {
    const value = body?.[field]
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : null
}

function stringField(body: Record<string, unknown> | null, field: string): string | null {
    const value = body?.[field]
    return typeof value === 'string' && value ? value : null
}

async function readJsonObject(response: Response): Promise<Record<string, unknown> | null> {
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) return null
    try {
        // Clone: the client's copy of the stream must stay untouched.
        const parsed: unknown = await response.clone().json()
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
        return parsed as Record<string, unknown>
    } catch {
        return null
    }
}

/**
 * `GET /api/activity`: the recorded feed, newest first, with the facet values
 * each filter offers. Deliberately a console endpoint rather than a cloud one:
 * it aggregates what this console did, across every cloud it serves.
 */
export function createActivityRoutes(log: ActivityLog = activityLog): Hono {
    const app = new Hono()

    app.onError((err, c) => {
        if (err instanceof CloudError) {
            const {status, body} = toHttpError(err)
            return c.json(body, status)
        }
        console.error(err)
        return c.text('Internal Server Error', 500)
    })

    app.get('/', (c) => c.json(log.query(parseFilter(c.req.query()))))

    return app
}

function parseFilter(query: Record<string, string | undefined>): ActivityFilter {
    const filter: ActivityFilter = {limit: clampLimit(query.limit)}

    if (query.cloud) filter.cloud = query.cloud
    if (query.service) filter.service = query.service
    if (query.operation) filter.operation = query.operation
    if (query.resourceType) filter.resourceType = query.resourceType
    if (query.search) filter.search = query.search
    if (query.cursor) filter.cursor = query.cursor

    if (query.status) {
        if (query.status !== 'success' && query.status !== 'failed') {
            throw new ValidationError('status must be success or failed.')
        }
        filter.status = query.status as ActivityStatus
    }
    if (query.from) filter.from = parseInstant(query.from, 'from')
    if (query.to) filter.to = parseInstant(query.to, 'to')

    return filter
}

/** Epoch seconds or milliseconds, or anything else `Date.parse` accepts. */
function parseInstant(raw: string, field: string): number {
    if (/^\d+$/.test(raw)) {
        const value = Number(raw)
        return value < 1e12 ? value * 1000 : value
    }
    const parsed = Date.parse(raw)
    if (Number.isNaN(parsed)) throw new ValidationError(`${field} must be a date or an epoch timestamp.`)
    return parsed
}

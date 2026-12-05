import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import type {CallToolResult, ToolAnnotations} from '@modelcontextprotocol/sdk/types.js'
import {z} from 'zod'
import {mapAwsSdkError} from '../adapter-aws/awsErrors'
import {CloudError, NotFoundError, NotSupportedError, toHttpError, ValidationError} from '../cloud-spi/errors'
import {isServiceType, SERVICE_TYPES} from '../cloud-spi/serviceCatalog'
import type {CloudProvider, CloudResource, CloudServiceType, ServiceSchema} from '../cloud-spi/types'
import {serviceForAccount} from '../cloudProxy'
import type {CloudProxyService} from '../service/CloudProxyService'
import {resolveScopedCloud} from '../service/defaultCloud'
import {connectionInfo} from './connectionInfo'
import {actionOffered, actionsFor, capabilityOf, MCP_ACTIONS, type ActionTarget, type McpAction, type McpActionKind} from './actions'

const CLOUDS = ['aws', 'azure', 'gcp', 'oci'] as const satisfies readonly CloudProvider[]

/** find_resources lists this many services at once, gives each this long, and answers within the total. */
const FIND_CONCURRENCY = 6
export const FIND_SERVICE_TIMEOUT_MS = 10_000
export const FIND_TOTAL_TIMEOUT_MS = 30_000
/** Above this many matches in one service, the rest are counted, not listed. */
const FIND_MAX_PER_SERVICE = 25

/**
 * Runs `work` over the items, at most `limit` at a time, and answers once every item has an answer or
 * `totalMs` passes. An item silent after `itemMs` is answered by `late`, but keeps its slot until its work
 * settles: an adapter call cannot be cancelled, and freeing the slot would run more than `limit` at once.
 * Items not started by the deadline are answered by `late` as well, and never start.
 */
export function boundedMap<T, R>(
    items: T[],
    limit: number,
    itemMs: number,
    totalMs: number,
    work: (item: T) => Promise<R>,
    late: (item: T, started: boolean) => R,
): Promise<R[]> {
    if (items.length === 0) return Promise.resolve([])
    return new Promise((resolve) => {
        const results = new Map<number, R>()
        let next = 0
        let open = true
        const finish = () => {
            if (!open) return
            open = false
            clearTimeout(total)
            resolve(items.map((item, i) => (results.has(i) ? results.get(i) as R : late(item, i < next))))
        }
        const answer = (i: number, result: R) => {
            if (!open || results.has(i)) return
            results.set(i, result)
            if (results.size === items.length) finish()
        }
        const start = () => {
            if (!open || next >= items.length) return
            const i = next++
            const timer = setTimeout(() => answer(i, late(items[i], true)), itemMs)
            work(items[i])
                .then((result) => answer(i, result), () => answer(i, late(items[i], true)))
                .finally(() => {
                    clearTimeout(timer)
                    start()
                })
        }
        const total = setTimeout(finish, totalMs)
        for (let k = 0; k < Math.min(limit, items.length); k++) start()
    })
}

export interface McpServerOptions {
    /** Resolves the account- and region-scoped dispatcher, as the console's routes do. */
    serviceFor?: (accountId?: string | null, region?: string | null) => CloudProxyService
    /** The one cloud offered when an emulator started this process (`FLOCI_CLOUD`), else null. */
    scope?: CloudProvider | null
    /** Offer only the tools and actions that change nothing. */
    readOnly?: boolean
    version?: string
    /** Told of every change a tool makes, whether it worked or not; reads are not reported. */
    onChange?: (change: McpChange) => void
}

/** One change an agent made, in the words the console's activity feed uses. */
export interface McpChange {
    cloud: CloudProvider
    service: CloudServiceType
    /** Create, Update, Delete, Tag, or the action in words: Send message, Upload object, ... */
    operation: string
    resourceType: string | null
    resourceName: string | null
    status: 'success' | 'failed'
    statusCode: number
    /** The failure as the tool reported it. */
    detail: string | null
}

/** `object.upload` reads as "Upload object", `sendMessage` as "Send message". */
export function actionOperation(action: string): string {
    const [level, verb] = action.includes('.') ? action.split('.', 2) : [null, action]
    const words = verb.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    const phrase = level ? `${words} ${level}` : words
    return phrase.charAt(0).toUpperCase() + phrase.slice(1)
}

/**
 * Whether a run_action call changes the emulator. An action's own readsOnly check wins over its kind:
 * item.query is a read, but a DynamoDB INSERT, UPDATE or DELETE statement run through it is not.
 */
export function actionChanges(entry: McpAction, target: ActionTarget, input: Record<string, unknown>): boolean {
    return !(entry.readsOnly?.(target, input) ?? entry.kind === 'read')
}

/**
 * The resource a run_action call changed, down to the child it acted on (`bucket/key`, `table/item`, `function/trigger`),
 * as the console's activity recorder names it. A copy names its destination.
 */
export function actionResourceName(id: string, input: Record<string, unknown>): string {
    const text = (key: string) => (typeof input[key] === 'string' && input[key] ? input[key] as string : undefined)
    const destination = text('destinationKey')
    if (destination) return `${text('destinationResourceId') ?? id}/${destination}`
    return [id, text('collectionId'), text('key') ?? text('itemId') ?? text('triggerId') ?? text('name')].filter(Boolean).join('/')
}

/** `FLOCI_MCP_READ_ONLY=true` (or 1) keeps an agent to reads. */
export function mcpReadOnlyFromEnv(env: Record<string, string | undefined> = process.env): boolean {
    return /^(1|true|yes)$/i.test(env.FLOCI_MCP_READ_ONLY ?? '')
}

const ANNOTATIONS: Record<McpActionKind, ToolAnnotations> = {
    read: {readOnlyHint: true, openWorldHint: false},
    write: {readOnlyHint: false, destructiveHint: false, openWorldHint: false},
    destructive: {readOnlyHint: false, destructiveHint: true, openWorldHint: false},
}

function ok(value: unknown): CallToolResult {
    return {content: [{type: 'text', text: JSON.stringify(value ?? {ok: true})}]}
}

/**
 * An adapter failure as the tool's error result, with the message the console
 * shows for it. Anything unexpected is logged and reported without its detail.
 */
function failure(err: unknown): CallToolResult {
    if (!(err instanceof CloudError) && !(err instanceof Error)) console.error(err)
    const {status, code, text} = describeFailure(err)
    return {isError: true, content: [{type: 'text', text: `${text} (${code}, HTTP ${status})`}]}
}

function describeFailure(err: unknown): {status: number; code: string; text: string} {
    const {status, body} = toHttpError(err, mapAwsSdkError)
    return {status, code: body.code, text: body.detail ? `${body.message}: ${body.detail}` : body.message}
}

function stringField(value: unknown, key: string): string | null {
    const field = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
    return typeof field === 'string' && field.length > 0 ? field : null
}

/**
 * The Floci MCP server: the console's cloud adapters as a handful of generic,
 * schema-driven tools. An agent reads a service's schema with describe_service,
 * then lists, creates and acts on its resources the way the console does, so a
 * service added to the console reaches agents with no change here.
 */
export function createMcpServer(options: McpServerOptions = {}): McpServer {
    const serviceFor = options.serviceFor ?? serviceForAccount
    const scope = options.scope === undefined ? resolveScopedCloud() : options.scope
    const readOnly = options.readOnly ?? mcpReadOnlyFromEnv()
    const clouds = scope ? [scope] : [...CLOUDS]

    const server = new McpServer(
        {name: 'floci', title: 'Floci', version: options.version ?? '0.0.0'},
        {
            instructions: [
                'Floci runs local emulators of AWS, Azure, GCP and OCI. These tools reach them through the Floci console\'s adapters.',
                'Start with floci_status, then list_services for a cloud. To find a resource by name without knowing its service, call find_resources. To write code, tests or CLI commands against an emulator, call connection_info for its endpoint, identity and variables instead of guessing them.',
                'Before creating or acting on a resource, call describe_service:',
                'its fields are the create form (name, type, required, options), and its actions are what run_action accepts for that service.',
                readOnly ? 'This server is read-only: nothing that changes an emulator is offered.' : '',
            ].filter(Boolean).join(' '),
        },
    )

    const cloud = z.enum(clouds as [CloudProvider, ...CloudProvider[]]).describe('The emulator: aws, azure, gcp or oci.')
    const service = z.string().min(1).describe('A service id from list_services, such as storage, queue, nosql or kms.')
    const account = z.string().optional().describe('AWS account id. Omit for the emulator\'s default account.')
    const region = z.string().optional().describe('AWS region. Omit for the default region.')
    const id = z.string().min(1).describe('The resource id, as list_resources returns it.')
    const scoped = {account, region}

    const target = (input: {cloud: CloudProvider; service: string; account?: string; region?: string}) => {
        if (!clouds.includes(input.cloud)) throw new NotFoundError('Unknown cloud')
        if (!isServiceType(input.service)) throw new NotFoundError(`Unknown service "${input.service}"; list_services names them`)
        return {
            proxy: serviceFor(input.account, input.region),
            cloud: input.cloud,
            serviceType: input.service as CloudServiceType,
        }
    }

    /** Runs one change and reports it, worked or failed, to onChange. */
    const recorded = async <T>(
        change: {cloud: CloudProvider; service: CloudServiceType; operation: string; resourceName: string | null},
        run: () => Promise<T>,
    ): Promise<T> => {
        try {
            const result = await run()
            options.onChange?.({
                ...change,
                resourceType: stringField(result, 'type'),
                resourceName: change.resourceName ?? stringField(result, 'name') ?? stringField(result, 'id'),
                status: 'success',
                statusCode: 200,
                detail: null,
            })
            return result
        } catch (err) {
            const {status, text} = describeFailure(err)
            options.onChange?.({...change, resourceType: null, status: 'failed', statusCode: status, detail: text})
            throw err
        }
    }

    const requireSchema = (proxy: CloudProxyService, cloudId: CloudProvider, serviceType: CloudServiceType): ServiceSchema => {
        const schema = proxy.schema(cloudId, serviceType)
        if (!schema) throw new NotFoundError(`${cloudId}/${serviceType} has no adapter; list_services shows what is available`)
        return schema
    }

    const tool = <S extends z.ZodRawShape>(
        name: string,
        kind: McpActionKind,
        title: string,
        description: string,
        shape: S,
        run: (input: z.infer<z.ZodObject<S>>) => Promise<unknown>,
    ) => {
        if (readOnly && kind !== 'read') return
        const handler = async (input: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
            try {
                return ok(await run(input))
            } catch (err) {
                return failure(err)
            }
        }
        // The SDK infers the callback's argument from the shape; with the shape
        // generic here that inference cannot be followed, so the handler is typed
        // by `run` above and handed over as is.
        server.registerTool(name, {title, description, inputSchema: shape, annotations: {title, ...ANNOTATIONS[kind]}}, handler as never)
    }

    tool('floci_status', 'read', 'Floci status',
        'Which emulators this server offers and whether each one is reachable.', scoped,
        async (input) => {
            const proxy = serviceFor(input.account, input.region)
            const statuses = await Promise.all(clouds.map((c) => proxy.status(c)))
            return {scope, readOnly, clouds: statuses}
        })

    tool('connection_info', 'read', 'Connection info',
        'How code, tests and CLIs on the user\'s machine reach one emulator: its endpoint, the account, region, project, subscription or tenancy in use, the environment variables that point the cloud\'s SDKs and CLI at it (what `floci <cloud> env` exports), and the setup a CLI still needs. The credentials are the emulator\'s fake ones.',
        {cloud, ...scoped},
        async (input) => {
            if (!clouds.includes(input.cloud)) throw new NotFoundError('Unknown cloud')
            return connectionInfo(input.cloud, {account: input.account, region: input.region})
        })

    tool('list_services', 'read', 'List services',
        'The services of one emulator, with whether each is available locally.', {cloud, ...scoped},
        async (input) => {
            const proxy = serviceFor(input.account, input.region)
            if (!clouds.includes(input.cloud)) throw new NotFoundError('Unknown cloud')
            const services = await proxy.services(input.cloud)
            return services.map(({service: id, displayName, description, availability, reason, group}) =>
                ({service: id, displayName, description, availability, ...(reason ? {reason} : {}), group}))
        })

    tool('describe_service', 'read', 'Describe a service',
        'A service\'s schema: the fields create_resource takes, the filters list_resources takes, what can be updated, and the run_action names it offers now.',
        {cloud, service, ...scoped},
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            const schema = requireSchema(proxy, c, serviceType)
            return {
                cloud: schema.cloud,
                service: schema.service,
                displayName: schema.displayName,
                notice: schema.notice,
                operations: schema.actions,
                createFields: schema.fields,
                updateFields: schema.updateFields,
                filters: schema.filters,
                capabilities: schema.capabilities,
                runActions: actionsFor(schema, readOnly, (method) => proxy.supports(c, serviceType, method)).map((name) => ({
                    name,
                    kind: MCP_ACTIONS.get(name)!.kind,
                    description: MCP_ACTIONS.get(name)!.description,
                    input: z.toJSONSchema(MCP_ACTIONS.get(name)!.input, {io: 'input'}),
                })),
            }
        })

    tool('list_resources', 'read', 'List resources',
        'The resources of a service: buckets, queues, tables, keys, functions and so on.', {
            cloud,
            service,
            search: z.string().optional().describe('Free-text filter on the name.'),
            filters: z.record(z.string(), z.string()).optional().describe('Values for the filters describe_service lists.'),
            ...scoped,
        },
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            const schema = requireSchema(proxy, c, serviceType)
            const declared = new Set(schema.filters.map((f) => f.name))
            const filters = Object.fromEntries(Object.entries(input.filters ?? {}).filter(([k]) => declared.has(k)))
            return proxy.listResources(c, serviceType, {search: input.search, filters})
        })

    tool('find_resources', 'read', 'Find resources',
        'Search every available service of one emulator for resources whose name or id contains the text, instead of listing service by service. Answers the matches grouped by service, and the services that failed or did not answer in time.', {
            cloud,
            query: z.string().trim().min(1).describe('Text the name or id contains, case ignored.'),
            services: z.array(z.string()).optional().describe('Search only these service ids.'),
            ...scoped,
        },
        async (input) => {
            if (!clouds.includes(input.cloud)) throw new NotFoundError('Unknown cloud')
            const proxy = serviceFor(input.account, input.region)
            const wanted = input.services ? new Set(input.services) : null
            const needle = input.query.toLowerCase()
            type Outcome = {service: string; skipped?: true; displayName?: string; found?: CloudResource[]; error?: string}
            // Each service is described inside its own slot and deadline, so one slow availability probe
            // holds up only that service, and a narrowed search never waits on the others.
            const outcomes = await boundedMap<CloudServiceType, Outcome>(
                SERVICE_TYPES.filter((s) => !wanted || wanted.has(s)),
                FIND_CONCURRENCY, FIND_SERVICE_TIMEOUT_MS, FIND_TOTAL_TIMEOUT_MS,
                async (service) => {
                    try {
                        const descriptor = await proxy.serviceDescriptor(input.cloud, service)
                        if (descriptor.availability !== 'available') return {service, skipped: true}
                        // Listed with and without the search, and merged: an adapter's own search can be narrower
                        // than "contains" (CloudWatch Logs takes it as a name prefix), while a capped listing keeps
                        // only the newest entries unless the search narrows it first (Athena's last 100 queries).
                        // Both settle before the slot is freed, so a failed listing never leaves its twin running.
                        const settled = await Promise.allSettled([
                            proxy.listResources(input.cloud, service, {search: input.query}),
                            proxy.listResources(input.cloud, service, {}),
                        ])
                        const failure = settled.find((r) => r.status === 'rejected')
                        if (failure) throw failure.reason
                        const [searchedList, fullList] = settled.map((r) => (r as PromiseFulfilledResult<CloudResource[]>).value)
                        const byId = new Map([...fullList, ...searchedList].map((r) => [r.id, r]))
                        const found = [...byId.values()].filter((r) => r.name.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle))
                        return {service, displayName: descriptor.displayName, found}
                    } catch (err) {
                        return {service, error: err instanceof Error ? err.message : String(err)}
                    }
                },
                (service, started) => ({
                    service,
                    error: started ? `no answer within ${FIND_SERVICE_TIMEOUT_MS / 1000} s` : 'not searched: the search ran out of time',
                }),
            )
            const searched = outcomes.filter((o) => !o.skipped)
            return {
                query: input.query,
                servicesSearched: searched.length,
                matches: searched.flatMap((r) => (r.found && r.found.length > 0 ? [{
                    service: r.service,
                    displayName: r.displayName,
                    resources: r.found.slice(0, FIND_MAX_PER_SERVICE).map(({id, name, type, region}) => ({id, name, type, region})),
                    ...(r.found.length > FIND_MAX_PER_SERVICE ? {more: r.found.length - FIND_MAX_PER_SERVICE} : {}),
                }] : [])),
                failed: searched.flatMap((r) => (r.error ? [{service: r.service, error: r.error}] : [])),
                ...(wanted ? {notSearched: [...wanted].filter((w) => !searched.some((o) => o.service === w))} : {}),
            }
        })

    tool('get_resource', 'read', 'Get a resource',
        'One resource with its details (metadata, tags, status).', {cloud, service, id, ...scoped},
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            const resource = await proxy.getResource(c, serviceType, input.id)
            if (!resource) throw new NotFoundError(`No ${serviceType} resource "${input.id}"`)
            return resource
        })

    tool('create_resource', 'write', 'Create a resource',
        'Create a resource from the fields describe_service lists as createFields.', {
            cloud,
            service,
            values: z.record(z.string(), z.unknown()).describe('Field name to value, per describe_service.'),
            ...scoped,
        },
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            const named = stringField(input.values, 'name')
            return recorded({cloud: c, service: serviceType, operation: 'Create', resourceName: named},
                () => proxy.createResource(c, serviceType, {values: input.values}))
        })

    tool('update_resource', 'write', 'Update a resource',
        'Change a resource\'s settings, from the fields describe_service lists as updateFields.', {
            cloud,
            service,
            id,
            values: z.record(z.string(), z.unknown()),
            ...scoped,
        },
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            return recorded({cloud: c, service: serviceType, operation: 'Update', resourceName: input.id},
                () => proxy.updateResource(c, serviceType, input.id, {values: input.values}))
        })

    tool('delete_resource', 'destructive', 'Delete a resource',
        'Delete a resource.', {cloud, service, id, ...scoped},
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            return recorded({cloud: c, service: serviceType, operation: 'Delete', resourceName: input.id}, async () => {
                await proxy.deleteResource(c, serviceType, input.id)
                return {ok: true}
            })
        })

    tool('update_tags', 'write', 'Update tags',
        'Add, change or remove tags on a resource. A null value removes that tag.', {
            cloud,
            service,
            id,
            tags: z.record(z.string(), z.string().nullable()),
            ...scoped,
        },
        async (input) => {
            const {proxy, cloud: c, serviceType} = target(input)
            return recorded({cloud: c, service: serviceType, operation: 'Tag', resourceName: input.id}, async () => {
                await proxy.updateTags(c, serviceType, input.id, input.tags)
                return {ok: true}
            })
        })

    // In a read-only server run_action is itself a read tool, and refuses any action that writes.
    // In full mode some actions empty a bucket or purge a queue, so the shared tool is marked destructive.
    tool('run_action', readOnly ? 'read' : 'destructive', 'Run an action',
        readOnly
            ? 'Run one of a service\'s read actions on a resource: read objects, list or query items, read a stream. describe_service lists the names and the input each takes.'
            : 'Run one of a service\'s actions on a resource: invoke a function, send or receive messages, read or write objects and items, encrypt, start an instance. describe_service lists the names and the input each takes.',
        {
            cloud,
            service,
            id,
            action: z.string().min(1).describe('A runActions name from describe_service, such as invoke, sendMessage, object.download or item.query.'),
            input: z.record(z.string(), z.unknown()).optional().describe('The action\'s input, per describe_service.'),
            ...scoped,
        },
        async (args) => {
            const {proxy, cloud: c, serviceType} = target(args)
            const entry = MCP_ACTIONS.get(args.action)
            if (!entry) throw new ValidationError(`Unknown action "${args.action}"; describe_service lists the actions of ${c}/${serviceType}`)
            if (readOnly && entry.kind !== 'read') throw new NotSupportedError(`${args.action} changes the emulator, and this server is read-only`)
            const schema = requireSchema(proxy, c, serviceType)
            if (!actionOffered(schema, entry, (method) => proxy.supports(c, serviceType, method))) {
                throw new NotSupportedError(capabilityOf(schema, entry)?.reason ?? `${c}/${serviceType} does not offer ${args.action}`)
            }
            const parsed = entry.input.safeParse(args.input ?? {})
            if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error))
            const actionTarget = {service: proxy, cloud: c, serviceType, id: args.id}
            if (readOnly && entry.readsOnly && !entry.readsOnly(actionTarget, parsed.data)) {
                throw new NotSupportedError(`This ${args.action} can change the emulator, and this server is read-only`)
            }
            // A read changes nothing, so it is not reported, as the console records only changes.
            if (!actionChanges(entry, actionTarget, parsed.data)) return entry.run(actionTarget, parsed.data)
            return recorded({cloud: c, service: serviceType, operation: actionOperation(args.action), resourceName: actionResourceName(args.id, parsed.data)},
                () => entry.run(actionTarget, parsed.data))
        })

    return server
}

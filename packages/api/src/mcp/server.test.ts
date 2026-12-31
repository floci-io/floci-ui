import {describe, expect, test} from 'bun:test'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {Hono} from 'hono'
import {createApiApp} from '../app'
import {NotFoundError} from '../cloud-spi/errors'
import {awsPipesSchema} from '../cloud-spi/pipesSchema'
import type {CloudProvider, CloudResource, CloudServiceAdapter, ServiceSchema} from '../cloud-spi/types'
import {createCloudAdapterRegistry} from '../cloudProxy'
import {CloudAdapterRegistry} from '../registry/CloudAdapterRegistry'
import {CloudProxyService} from '../service/CloudProxyService'
import type {RuntimeProbe} from '../service/runtimeProbe'
import {actionsFor, MCP_ACTIONS} from './actions'
import {MCP_REQUEST_TIMEOUT_SECONDS, mcpOriginAllowed} from './http'
import {activityLog} from '../service/activityLog'
import {actionChanges, actionOperation, actionResourceName, boundedMap, createMcpServer, mcpReadOnlyFromEnv, type McpChange, type McpServerOptions} from './server'

function stubProbes(): Record<CloudProvider, RuntimeProbe> {
    const reachable: RuntimeProbe = async () => {}
    return {aws: reachable, azure: reachable, gcp: reachable, oci: reachable}
}

const queueSchema: ServiceSchema = {
    cloud: 'aws',
    service: 'messaging',
    displayName: 'Queues',
    fields: [{name: 'queueName', label: 'Queue name', type: 'text', required: true}],
    actions: ['list', 'create', 'delete', 'inspect'],
    capabilities: {
        resourceActions: [
            {name: 'sendMessage', label: 'Send', enabled: true, status: 'available'},
            {name: 'receiveMessages', label: 'Receive', enabled: true, status: 'available'},
            {name: 'purgeQueue', label: 'Purge', enabled: false, status: 'blocked', reason: 'The runtime does not purge yet.'},
        ],
    },
    filters: [{name: 'kind', label: 'Kind', type: 'select', required: false}],
    columns: [],
}

function queue(id: string): CloudResource {
    return {id, name: id, cloud: 'aws', service: 'messaging', type: 'queue', region: 'us-east-1', createdAt: null, metadata: {}}
}

function queueAdapter(calls: string[]): CloudServiceAdapter {
    return {
        cloud: 'aws',
        service: 'messaging',
        schema: () => queueSchema,
        list: async (query) => {
            calls.push(`list ${JSON.stringify(query)}`)
            return [queue('orders')]
        },
        get: async (id) => (id === 'orders' ? queue(id) : null),
        create: async (input) => {
            calls.push(`create ${JSON.stringify(input.values)}`)
            return queue(String(input.values.queueName))
        },
        delete: async (id) => {
            if (id !== 'orders') throw new NotFoundError(`Queue "${id}" does not exist`)
            calls.push(`delete ${id}`)
        },
        sendMessage: async (id, body) => {
            calls.push(`send ${id} ${body}`)
            return {messageId: 'm-1'}
        },
        receiveMessages: async () => [],
        purgeQueue: async () => {
            calls.push('purge')
        },
    } as CloudServiceAdapter
}

async function connect(options: McpServerOptions = {}, calls: string[] = []) {
    const service = new CloudProxyService(new CloudAdapterRegistry([queueAdapter(calls)]), stubProbes(), null)
    const server = createMcpServer({serviceFor: () => service, scope: null, readOnly: false, ...options})
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.connect(serverSide)
    const client = new Client({name: 'test', version: '1'})
    await client.connect(clientSide)
    return {client, calls}
}

interface ToolText {
    isError?: boolean
    content: Array<{type: string; text: string}>
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = (await client.callTool({name, arguments: args})) as ToolText
    return {isError: result.isError === true, text: result.content[0].text}
}

describe('Floci MCP server', () => {
    test('offers the generic tools, and only the read ones when read-only', async () => {
        const {client} = await connect()
        const names = (await client.listTools()).tools.map((tool) => tool.name)
        expect(names).toEqual([
            'floci_status', 'connection_info', 'list_services', 'describe_service', 'list_resources', 'find_resources', 'get_resource',
            'create_resource', 'update_resource', 'delete_resource', 'update_tags', 'run_action',
        ])

        const readOnly = await connect({readOnly: true})
        const tools = (await readOnly.client.listTools()).tools
        expect(tools.map((tool) => tool.name)).toEqual([
            'floci_status', 'connection_info', 'list_services', 'describe_service', 'list_resources', 'find_resources', 'get_resource', 'run_action',
        ])
        expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true)
    })

    test('connection_info gives the endpoint and variables of the clouds in scope', async () => {
        const {client} = await connect({scope: 'gcp'})
        const info = JSON.parse((await call(client, 'connection_info', {cloud: 'gcp'})).text)
        expect(info.cloud).toBe('gcp')
        expect(info.env.CLOUDSDK_CORE_PROJECT).toBe(info.identity.project)
        expect((await call(client, 'connection_info', {cloud: 'aws'})).isError).toBe(true)
    })

    test('marks a delete, and run_action in full mode, as destructive', async () => {
        const {client} = await connect()
        const tools = (await client.listTools()).tools
        expect(tools.find((tool) => tool.name === 'delete_resource')?.annotations?.destructiveHint).toBe(true)
        // run_action can empty a bucket or purge a queue, and the client sees only the tool's hint.
        expect(tools.find((tool) => tool.name === 'run_action')?.annotations?.destructiveHint).toBe(true)
    })

    test('describe_service gives the create fields and the actions usable now', async () => {
        const {client} = await connect()
        const {text} = await call(client, 'describe_service', {cloud: 'aws', service: 'messaging'})
        const described = JSON.parse(text)
        expect(described.createFields.map((field: {name: string}) => field.name)).toEqual(['queueName'])
        expect(described.runActions.map((action: {name: string}) => action.name)).toEqual(['sendMessage', 'receiveMessages'])
        expect(described.runActions[0].input.required).toEqual(['body'])
    })

    test('lists, creates and deletes through the adapter, passing only declared filters', async () => {
        const {client, calls} = await connect()
        await call(client, 'list_resources', {cloud: 'aws', service: 'messaging', filters: {kind: 'fifo', other: 'x'}})
        await call(client, 'create_resource', {cloud: 'aws', service: 'messaging', values: {queueName: 'jobs'}})
        await call(client, 'delete_resource', {cloud: 'aws', service: 'messaging', id: 'orders'})
        expect(calls).toEqual(['list {"filters":{"kind":"fifo"}}', 'create {"queueName":"jobs"}', 'delete orders'])
    })

    test('an adapter failure is a tool error with the console\'s message', async () => {
        const {client} = await connect()
        const result = await call(client, 'delete_resource', {cloud: 'aws', service: 'messaging', id: 'missing'})
        expect(result.isError).toBe(true)
        expect(result.text).toBe('Resource not found: Queue "missing" does not exist (resource_not_found, HTTP 404)')
    })

    test('run_action runs an advertised action with validated input', async () => {
        const {client, calls} = await connect()
        const sent = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'sendMessage', input: {body: 'hi'}})
        expect(JSON.parse(sent.text)).toEqual({messageId: 'm-1'})
        expect(calls).toEqual(['send orders hi'])

        const invalid = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'sendMessage', input: {}})
        expect(invalid.isError).toBe(true)
        expect(invalid.text).toContain('body')
    })

    test('run_action refuses an action the schema does not offer, with its reason', async () => {
        const {client, calls} = await connect()
        const blocked = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'purgeQueue'})
        expect(blocked).toEqual({isError: true, text: expect.stringContaining('The runtime does not purge yet.')})

        const unadvertised = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'invoke'})
        expect(unadvertised.isError).toBe(true)
        expect(unadvertised.text).toContain('does not offer invoke')
        expect(calls).toEqual([])
    })

    test('a read-only server refuses a write action', async () => {
        const {client, calls} = await connect({readOnly: true})
        const result = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'sendMessage', input: {body: 'hi'}})
        expect(result.isError).toBe(true)
        expect(result.text).toContain('read-only')
        expect(calls).toEqual([])
    })

    test('reports each change, worked or failed, and no read', async () => {
        const changes: McpChange[] = []
        const {client} = await connect({onChange: (change) => changes.push(change)})
        await call(client, 'list_resources', {cloud: 'aws', service: 'messaging'})
        await call(client, 'get_resource', {cloud: 'aws', service: 'messaging', id: 'orders'})
        await call(client, 'create_resource', {cloud: 'aws', service: 'messaging', values: {queueName: 'jobs'}})
        await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'sendMessage', input: {body: 'hi'}})
        await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'purgeQueue'})
        await call(client, 'delete_resource', {cloud: 'aws', service: 'messaging', id: 'missing'})

        expect(changes).toEqual([
            {cloud: 'aws', service: 'messaging', operation: 'Create', resourceType: 'queue', resourceName: 'jobs', status: 'success', statusCode: 200, detail: null},
            {cloud: 'aws', service: 'messaging', operation: 'Send message', resourceType: null, resourceName: 'orders', status: 'success', statusCode: 200, detail: null},
            {
                cloud: 'aws', service: 'messaging', operation: 'Delete', resourceType: null, resourceName: 'missing',
                status: 'failed', statusCode: 404, detail: 'Resource not found: Queue "missing" does not exist',
            },
        ])
    })

    test('records a query that writes, and not one that reads', () => {
        const query = MCP_ACTIONS.get('item.query')!
        const table = {service: null as never, cloud: 'aws' as const, serviceType: 'nosql' as never, id: 'orders'}
        expect(actionChanges(query, table, {query: 'DELETE FROM "orders" WHERE pk = \'1\''})).toBe(true)
        expect(actionChanges(query, table, {query: 'SELECT * FROM "orders"'})).toBe(false)
        expect(actionChanges(MCP_ACTIONS.get('sendMessage')!, table, {body: 'hi'})).toBe(true)
        expect(actionChanges(MCP_ACTIONS.get('object.list')!, table, {})).toBe(false)
    })

    test('names the child an action changed, and the destination of a copy', () => {
        expect(actionResourceName('bucket-a', {sourceKey: 'report.txt', destinationKey: 'copy.txt', destinationResourceId: 'bucket-b'})).toBe('bucket-b/copy.txt')
        expect(actionResourceName('bucket-a', {sourceKey: 'report.txt', destinationKey: 'copy.txt'})).toBe('bucket-a/copy.txt')
        expect(actionResourceName('bucket-a', {key: 'logs/today.txt', text: 'x'})).toBe('bucket-a/logs/today.txt')
        expect(actionResourceName('db', {collectionId: 'users', itemId: '7'})).toBe('db/users/7')
        expect(actionResourceName('group', {name: 'stream-1'})).toBe('group/stream-1')
        expect(actionResourceName('orders', {body: 'hi'})).toBe('orders')
    })

    test('names an action the way the activity feed names operations', () => {
        expect(actionOperation('sendMessage')).toBe('Send message')
        expect(actionOperation('object.upload')).toBe('Upload object')
        expect(actionOperation('collection.create')).toBe('Create collection')
        expect(actionOperation('invoke')).toBe('Invoke')
    })

    test('find_resources searches every available service and reports the ones that failed', async () => {
        const bucketAdapter = {
            cloud: 'aws',
            service: 'storage',
            schema: () => ({...queueSchema, service: 'storage', displayName: 'Buckets'}),
            // Ignores the search, as some adapters do, so the tool filters too.
            list: async () => [
                {...queue('orders-archive'), service: 'storage', type: 'bucket'},
                {...queue('logs'), service: 'storage', type: 'bucket'},
            ],
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const brokenAdapter = {
            cloud: 'aws',
            service: 'nosql',
            schema: () => ({...queueSchema, service: 'nosql', displayName: 'Tables'}),
            list: async () => {
                throw new Error('runtime down')
            },
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const registry = new CloudAdapterRegistry([queueAdapter([]), bucketAdapter, brokenAdapter])
        const service = new CloudProxyService(registry, stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const found = JSON.parse((await call(client, 'find_resources', {cloud: 'aws', query: 'ORDERS'})).text)
        expect(found.servicesSearched).toBe(3)
        const byService = [...found.matches].sort((a: {service: string}, b: {service: string}) => a.service.localeCompare(b.service))
        expect(byService).toEqual([
            {service: 'messaging', displayName: expect.any(String), resources: [{id: 'orders', name: 'orders', type: 'queue', region: 'us-east-1'}]},
            {service: 'storage', displayName: expect.any(String), resources: [{id: 'orders-archive', name: 'orders-archive', type: 'bucket', region: 'us-east-1'}]},
        ])
        expect(found.failed).toEqual([{service: 'nosql', error: 'runtime down'}])

        const narrowed = JSON.parse((await call(client, 'find_resources', {cloud: 'aws', query: 'orders', services: ['storage', 'kms']})).text)
        expect(narrowed.servicesSearched).toBe(1)
        expect(narrowed.matches.map((m: {service: string}) => m.service)).toEqual(['storage'])
        expect(narrowed.notSearched).toEqual(['kms'])
    })

    test('find_resources finds what an adapter\'s narrower search would hide, and a narrowed search skips a stalled probe', async () => {
        const logsAdapter = {
            cloud: 'aws',
            service: 'logs',
            schema: () => ({...queueSchema, service: 'logs', displayName: 'Log groups'}),
            // CloudWatch Logs takes the search as a name prefix.
            list: async (query?: {search?: string}) => [{...queue('/aws/lambda/orders'), service: 'logs', type: 'log-group'}]
                .filter((r) => !query?.search || r.name.startsWith(query.search)),
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const stalledAdapter = {
            cloud: 'aws',
            service: 'xray',
            schema: () => ({...queueSchema, service: 'xray', displayName: 'Traces'}),
            resolveDescriptorOverride: () => new Promise(() => {}),
            list: async () => [],
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const service = new CloudProxyService(new CloudAdapterRegistry([logsAdapter, stalledAdapter]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const found = JSON.parse((await call(client, 'find_resources', {cloud: 'aws', query: 'lambda', services: ['logs']})).text)
        expect(found.matches).toEqual([{service: 'logs', displayName: expect.any(String), resources: [{id: '/aws/lambda/orders', name: '/aws/lambda/orders', type: 'log-group', region: 'us-east-1'}]}])
        expect(found.failed).toEqual([])
    })

    test('find_resources keeps a match that only a searched listing returns, as a capped one would drop it', async () => {
        const athenaAdapter = {
            cloud: 'aws',
            service: 'analytics',
            schema: () => ({...queueSchema, service: 'analytics', displayName: 'Queries'}),
            // Keeps the newest entries only, unless the search narrows the list first.
            list: async (query?: {search?: string}) => (query?.search
                ? [{...queue('old-orders-query'), service: 'analytics', type: 'query'}]
                : [{...queue('newest-query'), service: 'analytics', type: 'query'}]),
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const service = new CloudProxyService(new CloudAdapterRegistry([athenaAdapter]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const found = JSON.parse((await call(client, 'find_resources', {cloud: 'aws', query: 'orders', services: ['analytics']})).text)
        expect(found.matches.flatMap((m: {resources: Array<{id: string}>}) => m.resources.map((r) => r.id))).toEqual(['old-orders-query'])
    })

    test('find_resources frees a service\'s slot only once both of its listings have settled', async () => {
        let slowSettled = false
        const failingAdapter = {
            cloud: 'aws',
            service: 'analytics',
            schema: () => ({...queueSchema, service: 'analytics', displayName: 'Queries'}),
            list: async (query?: {search?: string}) => {
                if (query?.search) throw new Error('search refused')
                await new Promise((r) => setTimeout(r, 50))
                slowSettled = true
                return []
            },
            get: async () => null,
        } as unknown as CloudServiceAdapter
        const service = new CloudProxyService(new CloudAdapterRegistry([failingAdapter]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const found = JSON.parse((await call(client, 'find_resources', {cloud: 'aws', query: 'x', services: ['analytics']})).text)
        expect(found.failed).toEqual([{service: 'analytics', error: 'search refused'}])
        expect(slowSettled).toBe(true)
    })

    test('boundedMap answers a silent item late, keeps its slot until it settles, and never starts past the deadline', async () => {
        let running = 0
        let peak = 0
        const started: number[] = []
        const hang = new Set([0, 1])
        const results = await boundedMap([0, 1, 2, 3, 4], 2, 20, 120, async (n) => {
            started.push(n)
            running++
            peak = Math.max(peak, running)
            await new Promise((r) => setTimeout(r, hang.has(n) ? 1_000 : 5))
            running--
            return `ok ${n}`
        }, (n, wasStarted) => (wasStarted ? `late ${n}` : `skipped ${n}`))

        expect(peak).toBe(2)
        expect(started).toEqual([0, 1])
        expect(results).toEqual(['late 0', 'late 1', 'skipped 2', 'skipped 3', 'skipped 4'])
    })

    test('a server scoped to one cloud offers no other', async () => {
        const {client} = await connect({scope: 'azure'})
        const result = await call(client, 'describe_service', {cloud: 'aws', service: 'messaging'})
        expect(result.isError).toBe(true)
    })

    test('an unknown service names the tool that lists them', async () => {
        const {client} = await connect()
        const result = await call(client, 'get_resource', {cloud: 'aws', service: 'nope', id: 'x'})
        expect(result.text).toContain('list_services')
    })

    test('FLOCI_MCP_READ_ONLY turns read-only on', () => {
        expect(mcpReadOnlyFromEnv({FLOCI_MCP_READ_ONLY: 'true'})).toBe(true)
        expect(mcpReadOnlyFromEnv({FLOCI_MCP_READ_ONLY: '1'})).toBe(true)
        expect(mcpReadOnlyFromEnv({})).toBe(false)
    })
})

describe('run_action table', () => {
    test('names every action after its capability level', () => {
        for (const [name, action] of MCP_ACTIONS) {
            const prefix = {resourceActions: '', objectActions: 'object.', collectionActions: 'collection.', itemActions: 'item.'}[action.level]
            expect(name).toBe(prefix + action.capability)
        }
    })

    test('every registered adapter\'s schema resolves its actions', () => {
        const registry = createCloudAdapterRegistry()
        const clouds: CloudProvider[] = ['aws', 'azure', 'gcp', 'oci']
        for (const cloud of clouds) {
            for (const service of registry.servicesFor(cloud)) {
                const schema = registry.get(cloud, service)!.schema()
                for (const name of actionsFor(schema, false)) expect(MCP_ACTIONS.has(name)).toBe(true)
            }
        }
        const payment = registry.get('aws', 'paymentcryptography')!.schema()
        expect(actionsFor(payment, false)).toContain('setKeyUsage')
        expect(actionsFor(payment, true)).not.toContain('setKeyUsage')
        const usage = MCP_ACTIONS.get('setKeyUsage')!.input
        expect(usage.safeParse({enabled: false}).success).toBe(true)
        expect(usage.safeParse({enabled: 'maybe'}).success).toBe(false)
        for (const name of ['setKeyPolicy', 'setKeyReplication']) {
            expect(actionsFor(payment, false)).toContain(name)
            expect(actionsFor(payment, true)).not.toContain(name)
        }
        expect(MCP_ACTIONS.get('setKeyPolicy')!.input.safeParse({policy: null}).success).toBe(true)
        expect(MCP_ACTIONS.get('setKeyReplication')!.input.safeParse({addReplicationRegions: ['us-west-2']}).success).toBe(true)

        const s3 = registry.get('aws', 'storage')!.schema()
        expect(actionsFor(s3, false)).toContain('object.download')
        expect(actionsFor(s3, true)).not.toContain('object.upload')
    })
})

describe('run_action adapter actions', () => {
    const logsAdapter = (calls: unknown[]) => ({
        cloud: 'aws',
        service: 'logs',
        schema: () => ({...queueSchema, service: 'logs', displayName: 'Logs', capabilities: {}}),
        list: async () => [],
        get: async () => null,
        queryLogs: async (groups: string | string[], input: unknown) => {
            calls.push({groups, input})
            return {status: 'Complete', results: []}
        },
    } as unknown as CloudServiceAdapter)

    test('are offered when the service\'s adapter has the verb, as the console\'s panels are', () => {
        const registry = createCloudAdapterRegistry()
        const service = new CloudProxyService(registry, stubProbes(), null)
        const offered = (cloud: CloudProvider, svc: 'logs' | 'serverless' | 'database' | 'dsql' | 'messaging', readOnly = false) =>
            actionsFor(registry.get(cloud, svc)!.schema(), readOnly, (method) => service.supports(cloud, svc, method))

        expect(offered('aws', 'logs')).toContain('queryLogs')
        expect(offered('aws', 'serverless')).toEqual(expect.arrayContaining(['listTriggers', 'createTrigger', 'deleteTrigger']))
        expect(offered('azure', 'database')).toEqual(expect.arrayContaining(['listSqlDatabases', 'listSqlTables', 'querySql']))
        expect(offered('aws', 'dsql')).toEqual(expect.arrayContaining(['listSqlDatabases', 'listSqlTables', 'querySql']))
        // The RDS adapter has no SQL verbs, so its instances offer none.
        expect(offered('aws', 'database')).not.toContain('querySql')
        expect(offered('aws', 'messaging')).not.toContain('queryLogs')
        // SQL can change data and a trigger changes the function, so a read-only server keeps to the reads.
        expect(offered('azure', 'database', true)).toEqual(expect.arrayContaining(['listSqlDatabases', 'listSqlTables']))
        expect(offered('azure', 'database', true)).not.toContain('querySql')
        expect(offered('aws', 'serverless', true)).toEqual(expect.arrayContaining(['listTriggers']))
        expect(offered('aws', 'serverless', true)).not.toContain('createTrigger')
    })

    test('queryLogs queries this group and the others named, over the last hour by default', async () => {
        const calls: Array<{groups: string | string[]; input: {startTime: number; endTime: number; queryString: string; limit?: number}}> = []
        const service = new CloudProxyService(new CloudAdapterRegistry([logsAdapter(calls)]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const described = JSON.parse((await call(client, 'describe_service', {cloud: 'aws', service: 'logs'})).text)
        expect(described.runActions.map((a: {name: string}) => a.name)).toEqual(['queryLogs'])

        await call(client, 'run_action', {cloud: 'aws', service: 'logs', id: '/aws/lambda/a', action: 'queryLogs', input: {queryString: 'fields @message'}})
        await call(client, 'run_action', {
            cloud: 'aws', service: 'logs', id: '/aws/lambda/a', action: 'queryLogs',
            input: {queryString: 'fields @message', startTime: 10, endTime: 20, logGroupNames: ['/aws/lambda/b', '/aws/lambda/a']},
        })
        expect(calls[0].groups).toBe('/aws/lambda/a')
        expect(calls[0].input.endTime - calls[0].input.startTime).toBe(3600)
        expect(calls[1]).toEqual({groups: ['/aws/lambda/a', '/aws/lambda/b'], input: {queryString: 'fields @message', startTime: 10, endTime: 20, limit: undefined}})

        const refused = await call(client, 'run_action', {cloud: 'aws', service: 'messaging', id: 'orders', action: 'queryLogs', input: {queryString: 'x'}})
        expect(refused.isError).toBe(true)
    })
    const triggersAdapter = (calls: unknown[]) => ({
        cloud: 'aws',
        service: 'serverless',
        schema: () => ({...queueSchema, service: 'serverless', displayName: 'Functions', capabilities: {}}),
        list: async () => [],
        get: async () => null,
        listLambdaTriggers: async (fn: string) => {
            calls.push(['list', fn])
            return []
        },
        createLambdaTrigger: async (fn: string, input: unknown) => {
            calls.push(['create', fn, input])
            return {id: 'uuid-1', type: 'sqs'}
        },
        deleteLambdaTrigger: async (fn: string, triggerId: string, options: unknown) => {
            calls.push(['delete', fn, triggerId, options])
        },
    } as unknown as CloudServiceAdapter)

    const sqlAdapter = (calls: unknown[]) => ({
        cloud: 'aws',
        service: 'database',
        schema: () => ({...queueSchema, service: 'database', displayName: 'Databases', capabilities: {}}),
        list: async () => [],
        get: async () => null,
        listSqlDatabases: async (serverId: string, connection: unknown) => {
            calls.push(['databases', serverId, connection])
            return [{name: 'app'}]
        },
        listSqlTables: async (serverId: string, connection: unknown) => {
            calls.push(['tables', serverId, connection])
            return []
        },
        querySql: async (serverId: string, connection: unknown, query: string) => {
            calls.push(['query', serverId, connection, query])
            return {columns: ['n'], rows: [[1]]}
        },
    } as unknown as CloudServiceAdapter)

    test('trigger actions pass the function, trigger and options through, and record only the changes', async () => {
        const calls: unknown[] = []
        const changes: McpChange[] = []
        const service = new CloudProxyService(new CloudAdapterRegistry([triggersAdapter(calls)]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service, onChange: (change) => changes.push(change)})
        const run = (action: string, input?: Record<string, unknown>) =>
            call(client, 'run_action', {cloud: 'aws', service: 'serverless', id: 'orders-fn', action, ...(input ? {input} : {})})

        expect((await run('listTriggers')).isError).toBe(false)
        expect((await run('createTrigger', {type: 'sqs', queueNameOrUrl: 'orders', batchSize: 5})).isError).toBe(false)
        expect((await run('deleteTrigger', {triggerId: 'uuid-1', type: 'sqs'})).isError).toBe(false)
        expect((await run('createTrigger', {type: 'ftp'})).isError).toBe(true)

        expect(calls).toEqual([
            ['list', 'orders-fn'],
            ['create', 'orders-fn', {type: 'sqs', queueNameOrUrl: 'orders', batchSize: 5}],
            ['delete', 'orders-fn', 'uuid-1', {type: 'sqs', bucket: undefined}],
        ])
        expect(changes.map((c) => [c.operation, c.resourceName, c.status])).toEqual([
            ['Create trigger', 'orders-fn', 'success'],
            ['Delete trigger', 'orders-fn/uuid-1', 'success'],
        ])
    })

    test('SQL actions sign in with the credentials given, and a read-only server lists but never queries', async () => {
        const calls: unknown[] = []
        const changes: McpChange[] = []
        const service = new CloudProxyService(new CloudAdapterRegistry([sqlAdapter(calls)]), stubProbes(), null)
        const connection = {username: 'admin', password: 'secret', database: 'app', engine: 'postgresql'}
        const full = await connect({serviceFor: () => service, onChange: (change) => changes.push(change)})
        const run = (client: typeof full.client, action: string, input: Record<string, unknown>) =>
            call(client, 'run_action', {cloud: 'aws', service: 'database', id: 'cluster-1', action, input})

        expect((await run(full.client, 'listSqlDatabases', connection)).isError).toBe(false)
        expect((await run(full.client, 'listSqlTables', connection)).isError).toBe(false)
        expect(JSON.parse((await run(full.client, 'querySql', {...connection, query: 'SELECT 1'})).text)).toEqual({columns: ['n'], rows: [[1]]})
        expect(calls).toEqual([
            ['databases', 'cluster-1', connection],
            ['tables', 'cluster-1', connection],
            ['query', 'cluster-1', connection, 'SELECT 1'],
        ])
        expect(changes.map((c) => [c.operation, c.resourceName, c.status])).toEqual([['Query sql', 'cluster-1', 'success']])

        const readOnly = await connect({serviceFor: () => service, readOnly: true})
        expect((await run(readOnly.client, 'listSqlDatabases', connection)).isError).toBe(false)
        const refused = await run(readOnly.client, 'querySql', {...connection, query: 'SELECT 1'})
        expect(refused.isError).toBe(true)
        expect(calls).toHaveLength(4)
    })
})

describe('run_action inputs', () => {
    const target = (serviceType: string) => ({service: null as never, cloud: 'aws' as const, serviceType: serviceType as never, id: 't'})

    test('a document-store query that can write is not a read', () => {
        const query = MCP_ACTIONS.get('item.query')!
        expect(query.readsOnly!(target('nosql'), {query: 'SELECT * FROM "orders"'})).toBe(true)
        expect(query.readsOnly!(target('nosql'), {query: '  select * from "orders"'})).toBe(true)
        expect(query.readsOnly!(target('nosql'), {query: 'DELETE FROM "orders" WHERE pk = \'1\''})).toBe(false)
        expect(query.readsOnly!(target('nosql'), {query: 'INSERT INTO "orders" VALUE {\'pk\': \'1\'}'})).toBe(false)
        // A log filter pattern only reads.
        expect(query.readsOnly!(target('logs'), {query: 'ERROR'})).toBe(true)
    })

    test('a key query offers only the operators the parser takes', () => {
        const keyQuery = MCP_ACTIONS.get('item.keyQuery')!.input
        expect(keyQuery.safeParse({partitionKey: 'p', sortKey: {operator: 'eq', value: '1'}}).success).toBe(true)
        expect(keyQuery.safeParse({partitionKey: 'p', sortKey: {operator: 'EQ', value: '1'}}).success).toBe(false)
        expect(keyQuery.safeParse({partitionKey: 'p', sortKey: {operator: '=', value: '1'}}).success).toBe(false)
    })

    test('a download with no length stops reading once it passes the cap', async () => {
        const chunk = new Uint8Array(256 * 1024)
        let pulled = 0
        let cancelled = false
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled++
                controller.enqueue(chunk)
            },
            cancel() {
                cancelled = true
            },
        })
        const service = {getObject: async () => ({body, contentType: 'application/octet-stream', contentLength: null})}
        const download = MCP_ACTIONS.get('object.download')!
        const result = await download.run({...target('storage'), service: service as never}, {key: 'big.bin'})

        expect(result).toEqual({key: 'big.bin', contentType: 'application/octet-stream', contentLength: null, truncated: true})
        expect(cancelled).toBe(true)
        expect(pulled).toBeLessThan(10)
    })

    test('a small download comes back as text', async () => {
        const service = {getObject: async () => ({body: new Response('hello').body!, contentType: 'text/plain', contentLength: null})}
        const download = MCP_ACTIONS.get('object.download')!
        const result = await download.run({...target('storage'), service: service as never}, {key: 'a.txt'})

        expect(result).toEqual({key: 'a.txt', contentType: 'text/plain', contentLength: 5, text: 'hello'})
    })

    test('creating a collection names it', () => {
        const create = MCP_ACTIONS.get('collection.create')!.input
        expect(create.safeParse({name: 'app-2026-12-03'}).success).toBe(true)
        expect(create.safeParse({}).success).toBe(false)
    })
})

describe('the console API\'s /api/mcp route', () => {
    const service = new CloudProxyService(new CloudAdapterRegistry([queueAdapter([])]), stubProbes(), null)
    const app = createApiApp(new Hono(), null, new Hono(), {serviceFor: () => service, readOnly: false})

    const rpc = (body: unknown, headers: Record<string, string> = {}) =>
        app.request('http://localhost:4501/api/mcp', {
            method: 'POST',
            headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers},
            body: JSON.stringify(body),
        })

    test('answers initialize and tools/list', async () => {
        const init = await rpc({
            jsonrpc: '2.0', id: 1, method: 'initialize',
            params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 't', version: '1'}},
        })
        expect(init.status).toBe(200)
        expect((await init.json()).result.serverInfo.name).toBe('floci')

        const list = await rpc({jsonrpc: '2.0', id: 2, method: 'tools/list'})
        const tools = (await list.json()).result.tools.map((tool: {name: string}) => tool.name)
        expect(tools).toContain('describe_service')
    })

    test('records an agent\'s changes in the console\'s activity feed', async () => {
        await rpc({
            jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: {name: 'create_resource', arguments: {cloud: 'aws', service: 'messaging', values: {queueName: 'agent-made'}}},
        })
        const entry = activityLog.query({search: 'agent-made'}).items[0]
        expect(entry).toMatchObject({
            cloud: 'aws', service: 'messaging', operation: 'Create', resourceName: 'agent-made',
            status: 'success', source: 'AI agent (MCP)', httpMethod: 'POST', path: '/api/mcp',
        })
    })

    test('raises the request timeout, so a long emptyBucket still answers', async () => {
        const raised: number[] = []
        const server = {timeout: (_request: Request, seconds: number) => raised.push(seconds)}
        const response = await app.request('http://localhost:4501/api/mcp', {
            method: 'POST',
            headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream'},
            body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}),
        }, {server})
        expect(response.status).toBe(200)
        expect(raised).toEqual([MCP_REQUEST_TIMEOUT_SECONDS])
    })

    test('refuses a page on another origin', async () => {
        const response = await rpc({jsonrpc: '2.0', id: 1, method: 'tools/list'}, {origin: 'https://evil.example'})
        expect(response.status).toBe(403)
    })

    test('origin rule: none and same-origin pass, trusted ones pass', () => {
        const request = (origin?: string) => new Request('http://localhost:4502/mcp', {headers: origin ? {origin} : {}})
        expect(mcpOriginAllowed(request(), [])).toBe(true)
        expect(mcpOriginAllowed(request('http://localhost:4502'), [])).toBe(true)
        expect(mcpOriginAllowed(request('http://localhost:4500'), ['http://localhost:4500'])).toBe(true)
        expect(mcpOriginAllowed(request('http://evil.example'), [])).toBe(false)
        // DNS rebinding: the attacker's name resolves here, so its origin matches the request URL.
        const rebound = new Request('http://evil.example:4502/mcp', {headers: {origin: 'http://evil.example:4502'}})
        expect(mcpOriginAllowed(rebound, [])).toBe(false)
        expect(mcpOriginAllowed(rebound, ['http://evil.example:4502'])).toBe(true)
    })
})

describe('run_action pipes', () => {
    test('start and stop reach the pipes adapter, not the compute one', async () => {
        const calls: string[] = []
        const pipe = {...queue('orders-pipe'), service: 'pipes', type: 'pipe', status: 'RUNNING'}
        const pipesAdapter = {
            cloud: 'aws',
            service: 'pipes',
            schema: () => awsPipesSchema(),
            list: async () => [pipe],
            get: async () => pipe,
            start: async (id: string) => { calls.push(`start ${id}`) },
            stop: async (id: string) => { calls.push(`stop ${id}`) },
        } as unknown as CloudServiceAdapter
        const computeAdapter = {
            cloud: 'aws',
            service: 'compute',
            schema: () => ({...queueSchema, service: 'compute', displayName: 'Compute', capabilities: {}}),
            list: async () => [],
            get: async () => null,
            start: async (id: string) => { calls.push(`compute start ${id}`) },
        } as unknown as CloudServiceAdapter
        const service = new CloudProxyService(new CloudAdapterRegistry([pipesAdapter, computeAdapter]), stubProbes(), null)
        const {client} = await connect({serviceFor: () => service})

        const described = JSON.parse((await call(client, 'describe_service', {cloud: 'aws', service: 'pipes'})).text)
        expect(described.runActions.map((a: {name: string}) => a.name)).toEqual(expect.arrayContaining(['start', 'stop']))

        const started = await call(client, 'run_action', {cloud: 'aws', service: 'pipes', id: 'orders-pipe', action: 'start'})
        const stopped = await call(client, 'run_action', {cloud: 'aws', service: 'pipes', id: 'orders-pipe', action: 'stop'})

        expect(started.isError).not.toBe(true)
        expect(stopped.isError).not.toBe(true)
        expect(calls).toEqual(['start orders-pipe', 'stop orders-pipe'])
    })
})

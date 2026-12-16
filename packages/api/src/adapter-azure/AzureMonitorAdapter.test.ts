import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {AzureMonitorAdapter} from './AzureMonitorAdapter'
import type {AzureRuntimeClient} from '../azure'
import {AccessDeniedError, ConflictError, NotFoundError, NotImplementedByRuntimeError, NotSupportedError, RateLimitedError, RuntimeError, RuntimeUnavailableError, ValidationError} from '../cloud-spi/errors'

const originalSubscription = process.env.FLOCI_AZURE_SUBSCRIPTION_ID
beforeEach(() => { delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID })
afterEach(() => {
    if (originalSubscription === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
    else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = originalSubscription
})

const record = {id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.OperationalInsights/workspaces/workspace-test', name: 'workspace-test', location: 'eastus', sku: {name: 'basic'}, properties: {provisioningState: 'Succeeded', customerId: 'workspace-guid', retentionInDays: 30, sku: {name: 'PerGB2018'}}}
function setup(handler: (path: string, init: RequestInit) => unknown) {
    const calls: {path: string; init: RequestInit}[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        calls.push({path, init})
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
        const result = handler(path, init)
        return result === null ? null : Response.json(result)
    }}
    return {adapter: new AzureMonitorAdapter(client), calls}
}

describe('AzureMonitorAdapter', () => {
    test('maps real ARM fields and searches by name', async () => {
        const {adapter} = setup(path => path.includes('Microsoft.Insights') ? {value: []} : {value: [record]})
        const rows = await adapter.list()
        expect(rows[0].id).toBe('workspace/rg/workspace-test')
        expect(rows[0].metadata.resourceGroup).toBe('rg')
        expect(await adapter.list({search: 'missing'})).toEqual([])
    })
    test('empty lists stay empty', async () => {
        const {adapter} = setup(() => ({value: []}))
        expect(await adapter.list()).toEqual([])
    })
    test('follows nextLink and refuses pagination loops', async () => {
        const {adapter} = setup(() => ({value: [], nextLink: '/loop'}))
        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
    test('components expose their connection string and refuse delete', async () => {
        const component = {...record, id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Insights/components/app', name: 'app', properties: {ConnectionString: 'InstrumentationKey=key;ApplicationId=app-id'}}
        const {adapter, calls} = setup(() => component)
        const resource = await adapter.get('component/rg/app')
        expect(resource?.metadata.connectionString).toBe('InstrumentationKey=key;ApplicationId=app-id')
        expect(resource?.unavailableActions?.delete).toBeTruthy()
        await expect(adapter.delete('component/rg/app')).rejects.toThrow('Only workspaces')
        expect(calls.some(call => call.init.method === 'DELETE')).toBe(false)
    })
    test('missing resource stays null', async () => {
        const {adapter} = setup(() => null)
        expect(await adapter.get('workspace/rg/workspace-test')).toBeNull()
    })
    test('invalid name fails before writing', async () => {
        const {adapter, calls} = setup(() => null)
        await expect(adapter.create({values: {name: '!', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
    test.each([0, '0', false, true, null, [30], {}, 29, 731, 30.5, 'invalid'].map(retentionInDays => ({retentionInDays})))('rejects explicit invalid retention %j before calling the runtime', async ({retentionInDays}) => {
        const {adapter, calls} = setup(() => null)
        await expect(adapter.create({values: {name: 'workspace-test', resourceGroup: 'rg', retentionInDays}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
    test.each([undefined, '', '   '])('defaults omitted or blank retention %j to 30', async retentionInDays => {
        const {adapter, calls} = setup((path, init) => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : init.method === 'PUT' ? record : null)
        await adapter.create({values: {name: 'workspace-test', resourceGroup: 'rg', retentionInDays}})
        expect(JSON.parse(String(calls.find(call => call.init.method === 'PUT')!.init.body)).properties.retentionInDays).toBe(30)
    })
    test.each([30, 730, '60'])('preserves valid numeric or form retention %j', async retentionInDays => {
        const {adapter, calls} = setup((path, init) => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : init.method === 'PUT' ? record : null)
        await adapter.create({values: {name: 'workspace-test', resourceGroup: 'rg', retentionInDays}})
        expect(JSON.parse(String(calls.find(call => call.init.method === 'PUT')!.init.body)).properties.retentionInDays).toBe(Number(retentionInDays))
    })
    test('duplicate creates do not overwrite a resource', async () => {
        const {adapter, calls} = setup(path => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : path.includes('-search/indexes') ? {value: []} : record)
        await expect(adapter.create({values: {name: 'workspace-test', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some(call => call.init.method === 'PUT')).toBe(false)
    })
    test('creates the provider request and deletes at the same address', async () => {
        const {adapter, calls} = setup((path, init) => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : init.method === 'PUT' ? record : null)
        const created = await adapter.create({values: {name: 'workspace-test', resourceGroup: 'rg'}})
        expect(created.id).toBe('workspace/rg/workspace-test')
        const put = calls.find(call => call.init.method === 'PUT')!
        expect(put.path).toContain('/providers/Microsoft.OperationalInsights/workspaces/workspace-test?api-version=')
        expect(JSON.parse(String(put.init.body)).location).toBeTruthy()
        await adapter.delete(created.id)
        expect(calls.at(-1)?.path).toBe(put.path)
        expect(calls.at(-1)?.init.method).toBe('DELETE')
    })
})

test('honors the configured subscription for discovery and mutations', async () => {
    const previous = process.env.FLOCI_AZURE_SUBSCRIPTION_ID
    process.env.FLOCI_AZURE_SUBSCRIPTION_ID = 'selected-subscription'
    const paths: string[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        paths.push(path)
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'other-subscription'}, {subscriptionId: 'selected-subscription'}]})
        if (path.includes('resourceGroups?')) return Response.json({value: [{name: 'rg'}]})
        if (init.method === 'PUT') return Response.json({id: path.split('?')[0], name: 'test-resource', properties: {}})
        if (init.method === 'DELETE') return new Response(null, {status: 204})
        if (path.includes('-servicebus')) return Response.json({namespaces: []})
        if (/\/(searchServices|workspaces|components|namespaces)\?/.test(path)) return Response.json({value: []})
        return null
    }}
    try {
        const adapter = new AzureMonitorAdapter(client)
        await adapter.list()
        await adapter.create({values: {name: 'test-resource', resourceGroup: 'rg'}})
        await adapter.delete('workspace/rg/test-resource')
        const armPaths = paths.filter(path => path.startsWith('/subscriptions/') )
        expect(armPaths.length).toBeGreaterThan(2)
        expect(armPaths.every(path => path.startsWith('/subscriptions/selected-subscription/'))).toBe(true)
    } finally {
        if (previous === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
        else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = previous
    }
})

test('maps ARM tags to shared inspector pairs', async () => {
    const {adapter} = setup(() => ({...record, tags: {owner: 'review', environment: 'local'}}))
    expect((await adapter.get('workspace/rg/workspace-test'))?.metadata.tags).toEqual([{key: 'owner', value: 'review'}, {key: 'environment', value: 'local'}])
})

test('uses workspace createdDate and component CreationDate independently', async () => {
    const createdDate = '2026-12-09T10:00:00Z'
    const {adapter} = setup(path => path.includes('/components/') ? {...record, id: record.id.replace('Microsoft.OperationalInsights/workspaces', 'Microsoft.Insights/components'), properties: {createdDate: 'wrong', CreationDate: createdDate}} : {...record, properties: {createdDate, CreationDate: 'wrong'}})
    expect((await adapter.get('workspace/rg/workspace-test'))?.createdAt).toBe(createdDate)
    expect((await adapter.get('component/rg/workspace-test'))?.createdAt).toBe(createdDate)
})

function controlledRuntime() {
    const resources = new Map<string, typeof record>()
    const puts: {path: string; retention: number}[] = []
    let onPut: (() => Promise<void>) | undefined
    function client(endpoint = 'http://monitor-runtime', subscription = 'sub'): AzureRuntimeClient {
        return {endpoint, accountName: 'account', async fetch(path, init) {
            if (path === '/subscriptions') return Response.json({value: [{subscriptionId: subscription}]})
            if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'rg'}, {name: 'other'}]})
            const key = `${endpoint.replace(/\/+$/, '')}${path.split('?')[0]}`.toLowerCase()
            if (init.method === 'PUT') {
                const body = JSON.parse(String(init.body))
                puts.push({path, retention: body.properties.retentionInDays})
                await onPut?.()
                const created = {...record, id: path.split('?')[0], name: path.split('?')[0].split('/').at(-1)!, properties: {...record.properties, ...body.properties}}
                resources.set(key, created)
                return Response.json(created)
            }
            const existing = resources.get(key)
            return existing ? Response.json(existing) : null
        }}
    }
    return {client, resources, puts, setPutHook(hook?: () => Promise<void>) { onPut = hook }}
}

function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return {promise, resolve}
}

const createValues = {name: 'workspace-test', resourceGroup: 'rg', retentionInDays: 30}

async function nextTurn() {
    await new Promise<void>(resolve => setImmediate(resolve))
}

describe('workspace create serialization', () => {
    test.each([false, true])('only one case-insensitive create wins across adapter instances: %j', async separateInstance => {
        const runtime = controlledRuntime()
        const entered = deferred(), release = deferred()
        runtime.setPutHook(async () => { entered.resolve(); await release.promise })
        const firstAdapter = new AzureMonitorAdapter(runtime.client())
        const secondAdapter = separateInstance ? new AzureMonitorAdapter(runtime.client('http://monitor-runtime/')) : firstAdapter
        const first = firstAdapter.create({values: createValues})
        await entered.promise
        const second = secondAdapter.create({values: {...createValues, name: 'WORKSPACE-TEST', resourceGroup: 'RG', retentionInDays: 90}})
        await nextTurn()
        const pendingWrites = runtime.puts.length
        release.resolve()
        const results = await Promise.allSettled([first, second])
        expect(pendingWrites).toBe(1)
        expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
        expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError)
        expect(runtime.puts.map(put => put.retention)).toEqual([30])
        expect([...runtime.resources.values()][0].properties.retentionInDays).toBe(30)
    })

    test.each(['runtime', 'subscription', 'group', 'name'])('independent %s does not wait for another create', async scope => {
        const runtime = controlledRuntime()
        const entered = deferred(), release = deferred()
        runtime.setPutHook(async () => { entered.resolve(); await release.promise })
        const first = new AzureMonitorAdapter(runtime.client()).create({values: createValues})
        await entered.promise
        const second = new AzureMonitorAdapter(runtime.client(scope === 'runtime' ? 'http://another-runtime' : undefined, scope === 'subscription' ? 'another-sub' : undefined)).create({values: {...createValues,
            ...(scope === 'group' ? {resourceGroup: 'other'} : {}), ...(scope === 'name' ? {name: 'another-workspace'} : {})}})
        await nextTurn()
        const pendingWrites = runtime.puts.length
        release.resolve()
        await Promise.all([first, second])
        expect(pendingWrites).toBe(2)
        expect(runtime.resources.size).toBe(2)
    })

    test('a failed PUT releases a queued create and later calls can use the same key', async () => {
        const runtime = controlledRuntime()
        const entered = deferred(), release = deferred()
        let attempts = 0
        runtime.setPutHook(async () => {
            if (++attempts === 1) { entered.resolve(); await release.promise; throw new RuntimeError('PUT failed') }
        })
        const first = new AzureMonitorAdapter(runtime.client()).create({values: createValues})
        await entered.promise
        const second = new AzureMonitorAdapter(runtime.client()).create({values: createValues})
        release.resolve()
        const results = await Promise.allSettled([first, second])
        expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled'])
        expect((results[0] as PromiseRejectedResult).reason).toBeInstanceOf(RuntimeError)
        runtime.resources.clear()
        await new AzureMonitorAdapter(runtime.client()).create({values: createValues})
        expect(runtime.puts).toHaveLength(3)
    })

    test('one create uses its originally selected subscription for its check and PUT', async () => {
        process.env.FLOCI_AZURE_SUBSCRIPTION_ID = 'original-sub'
        const paths: string[] = []
        const {adapter} = setup((path, init) => {
            paths.push(path)
            if (path.includes('/resourceGroups?')) {
                process.env.FLOCI_AZURE_SUBSCRIPTION_ID = 'changed-sub'
                return {value: [{name: 'rg'}]}
            }
            return init.method === 'PUT' ? record : null
        })
        await adapter.create({values: createValues})
        expect(paths.length).toBeGreaterThan(2)
        expect(paths.every(path => path.startsWith('/subscriptions/original-sub/'))).toBe(true)
    })
})

describe('optional Application Insights collection', () => {
    function collectionClient(error: Error, options: {workspaces?: boolean; laterPage?: boolean; empty?: boolean} = {}): AzureRuntimeClient {
        return {endpoint: 'http://collection-runtime', accountName: 'account', async fetch(path) {
            if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
            if (path.includes('/workspaces?')) {
                if (options.workspaces) throw error
                return Response.json({value: options.empty ? [] : [record]})
            }
            if (options.laterPage && path.includes('/components?')) return Response.json({value: [{...record, id: record.id.replace('Microsoft.OperationalInsights/workspaces', 'Microsoft.Insights/components')}], nextLink: '/next-components'})
            throw error
        }}
    }
    test.each([new NotFoundError('unknown route'), new NotImplementedByRuntimeError('unknown route')])('keeps and filters workspace rows for unsupported initial components: %s', async error => {
        const adapter = new AzureMonitorAdapter(collectionClient(error))
        expect((await adapter.list()).map(row => row.name)).toEqual(['workspace-test'])
        expect(await adapter.list({search: 'missing'})).toEqual([])
        expect(await new AzureMonitorAdapter(collectionClient(error, {empty: true})).list()).toEqual([])
    })
    test.each([new AccessDeniedError('403'), new RuntimeUnavailableError('503'), new RateLimitedError('429'), new NotSupportedError('adapter gap'), new SyntaxError('invalid JSON')])('propagates unrelated components errors: %s', async error => {
        await expect(new AzureMonitorAdapter(collectionClient(error)).list()).rejects.toBe(error)
    })
    test.each([new NotFoundError('404'), new NotImplementedByRuntimeError('501')])('propagates errors from required workspaces: %s', async error => {
        await expect(new AzureMonitorAdapter(collectionClient(error, {workspaces: true})).list()).rejects.toBe(error)
    })
    test.each([new NotFoundError('404'), new NotImplementedByRuntimeError('501')])('does not discard a later components page failure: %s', async error => {
        await expect(new AzureMonitorAdapter(collectionClient(error, {laterPage: true})).list()).rejects.toBe(error)
    })
})

import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {AzureSearchAdapter} from './AzureSearchAdapter'
import type {AzureRuntimeClient} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'

const originalSubscription = process.env.FLOCI_AZURE_SUBSCRIPTION_ID
beforeEach(() => { delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID })
afterEach(() => {
    if (originalSubscription === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
    else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = originalSubscription
})

const record = {id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Search/searchServices/search-test', name: 'search-test', location: 'eastus', sku: {name: 'basic'}, properties: {provisioningState: 'Succeeded', customerId: 'workspace-guid', retentionInDays: 30, sku: {name: 'PerGB2018'}}}
function setup(handler: (path: string, init: RequestInit) => unknown) {
    const calls: {path: string; init: RequestInit}[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        calls.push({path, init})
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
        const result = handler(path, init)
        return result === null ? null : Response.json(result)
    }}
    return {adapter: new AzureSearchAdapter(client), calls}
}

describe('AzureSearchAdapter', () => {
    test('maps real ARM fields and searches by name', async () => {
        const {adapter} = setup(path => path.includes('Microsoft.Insights') ? {value: []} : {value: [record]})
        const rows = await adapter.list()
        expect(rows[0].id).toBe('rg/search-test')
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
    test('inspect includes index statistics without fetching documents', async () => {
        const {adapter, calls} = setup(path => path.includes('/listAdminKeys?') ? {primaryKey: 'synthetic-key'} : path.includes('/search.stats') ? {documentCount: 12} : path.includes('-search/indexes') ? {value: [{name: 'products'}]} : record)
        expect((await adapter.get('rg/search-test'))?.metadata.indexes).toEqual([{name: 'products', documentCount: 12}])
        expect(calls.some(call => call.path.includes('/docs'))).toBe(false)
    })
    test('rejects a hyphen in the second character', async () => {
        const {adapter} = setup(() => null)
        await expect(adapter.create({values: {name: 'a-b', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ValidationError)
    })
    test('missing resource stays null', async () => {
        const {adapter} = setup(() => null)
        expect(await adapter.get('rg/search-test')).toBeNull()
    })
    test('invalid name fails before writing', async () => {
        const {adapter, calls} = setup(() => null)
        await expect(adapter.create({values: {name: '!', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
    test('duplicate creates do not overwrite a resource', async () => {
        const {adapter, calls} = setup(path => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : path.includes('-search/indexes') ? {value: []} : record)
        await expect(adapter.create({values: {name: 'search-test', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some(call => call.init.method === 'PUT')).toBe(false)
    })
    test('creates the provider request and deletes at the same address', async () => {
        const {adapter, calls} = setup((path, init) => path.includes('/resourceGroups?') ? {value: [{name: 'rg'}]} : init.method === 'PUT' ? record : null)
        const created = await adapter.create({values: {name: 'search-test', resourceGroup: 'rg'}})
        expect(created.id).toBe('rg/search-test')
        const put = calls.find(call => call.init.method === 'PUT')!
        expect(put.path).toContain('/providers/Microsoft.Search/searchServices/search-test?api-version=')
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
        const adapter = new AzureSearchAdapter(client)
        await adapter.list()
        await adapter.create({values: {name: 'test-resource', resourceGroup: 'rg'}})
        await adapter.delete('rg/test-resource')
        const armPaths = paths.filter(path => path.startsWith('/subscriptions/') )
        expect(armPaths.length).toBeGreaterThan(2)
        expect(armPaths.every(path => path.startsWith('/subscriptions/selected-subscription/'))).toBe(true)
    } finally {
        if (previous === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
        else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = previous
    }
})

test('authenticates index and statistics reads without returning the admin key', async () => {
    const {adapter, calls} = setup(path => path.includes('/listAdminKeys?') ? {primaryKey: 'synthetic-key'} : path.includes('/search.stats') ? {documentCount: 4} : path.includes('-search/indexes') ? {value: [{name: 'products'}]} : {...record, tags: {team: 'search'}})
    const resource = await adapter.get('rg/search-test')
    expect(resource?.metadata.tags).toEqual([{key: 'team', value: 'search'}])
    expect(resource?.metadata.indexes).toEqual([{name: 'products', documentCount: 4}])
    expect(calls.find(call => call.path.includes('listAdminKeys'))?.init.method).toBe('POST')
    for (const call of calls.filter(call => call.path.includes('-search/indexes'))) expect(new Headers(call.init.headers).get('api-key')).toBe('synthetic-key')
    expect(JSON.stringify(resource)).not.toContain('synthetic-key')
})
test('keeps ARM details when admin keys or index reads are unavailable', async () => {
    for (const fail of ['keys', 'indexes']) {
        const {adapter, calls} = setup(path => {
            if (path.includes('/listAdminKeys?')) { if (fail === 'keys') throw new RuntimeError('unavailable'); return {primaryKey: 'key'} }
            if (path.includes('-search/indexes')) throw new RuntimeError('unavailable')
            return record
        })
        const resource = await adapter.get('rg/search-test')
        expect(resource?.name).toBe(record.name)
        expect(resource?.metadata.indexes).toBeUndefined()
        expect(resource?.metadata.indexesUnavailableReason).toBeTruthy()
        if (fail === 'keys') expect(calls.some(call => call.path.includes('-search/indexes'))).toBe(false)
    }
})
test('duplicate preflight uses ARM only, independent of data-plane failures', async () => {
    const {adapter, calls} = setup(path => path.includes('resourceGroups?') ? {value: [{name: 'rg'}]} : record)
    await expect(adapter.create({values: {name: 'search-test', resourceGroup: 'rg'}})).rejects.toBeInstanceOf(ConflictError)
    expect(calls.some(call => call.path.includes('listAdminKeys') || call.path.includes('-search/indexes'))).toBe(false)
})

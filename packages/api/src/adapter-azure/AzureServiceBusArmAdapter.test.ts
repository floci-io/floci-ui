import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {AzureServiceBusAdapter} from './AzureServiceBusAdapter'
import {AccessDeniedError, ConflictError, NotFoundError, NotImplementedByRuntimeError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {AzureRuntimeClient} from '../azure'

const originalSubscription = process.env.FLOCI_AZURE_SUBSCRIPTION_ID
beforeEach(() => { delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID })
afterEach(() => {
    if (originalSubscription === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
    else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = originalSubscription
})

const namespace = '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.ServiceBus/namespaces/test-namespace'
function setup() {
    const records = new Map<string, Record<string, unknown>>()
    const writes: {path: string; body: unknown}[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
        if (path === '/account-servicebus/namespaces') return Response.json({namespaces: [{name: 'old-namespace', mocked: true}]})
        if (path.startsWith('/account-servicebus/namespaces/')) return path.endsWith('/old-namespace') ? Response.json({name: 'old-namespace', mocked: true}) : null
        if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'rg'}]})
        const key = path.split('?')[0]
        if (init.method === 'PUT') {
            const body = JSON.parse(String(init.body))
            writes.push({path, body})
            const record = {id: key, name: key.split('/').at(-1), ...body}
            records.set(key, record)
            return Response.json(record)
        }
        if (init.method === 'DELETE') { records.delete(key); return new Response(null, {status: 204}) }
        if (records.has(key)) return Response.json(records.get(key))
        if (/\/(namespaces|queues|topics|subscriptions)$/.test(key)) {
            const rows = [...records.values()].filter(row => {
                const id = String(row.id)
                return key.endsWith('/providers/Microsoft.ServiceBus/namespaces')
                    ? id === namespace
                    : id.startsWith(key + '/') && !id.slice(key.length + 1).includes('/')
            })
            return Response.json({value: rows})
        }
        return null
    }}
    return {adapter: new AzureServiceBusAdapter(client), writes, client}
}

describe('Service Bus ARM entities', () => {
    test('creates, inspects and deletes namespace, queue, topic and subscription', async () => {
        const {adapter, writes} = setup()
        const ns = await adapter.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}})
        const queue = await adapter.create({values: {kind: 'queue', namespaceName: 'orders', parentId: ns.id}})
        const topic = await adapter.create({values: {kind: 'topic', namespaceName: 'events', parentId: ns.id}})
        const sub = await adapter.create({values: {kind: 'subscription', namespaceName: 'worker', parentId: topic.id}})
        expect(writes).toHaveLength(4)
        expect(writes[3].path).toContain('/topics/events/subscriptions/worker?api-version=2024-01-01')
        expect((await adapter.get(ns.id))?.metadata.queues).toHaveLength(1)
        expect((await adapter.get(topic.id))?.metadata.subscriptions).toHaveLength(1)
        const rows = await adapter.list()
        expect(rows).toHaveLength(5)
        expect(rows.find(row => row.name === 'old-namespace')?.metadata.childrenUnavailableReason).toBeTruthy()
        expect(await adapter.list({search: 'worker'})).toHaveLength(1)
        for (const row of [sub, topic, queue, ns]) { await adapter.delete(row.id); expect(await adapter.get(row.id)).toBeNull() }
    })
    test('rejects invalid parents and names before writing', async () => {
        const {adapter, writes} = setup()
        await expect(adapter.create({values: {kind: 'queue', namespaceName: 'queue', parentId: 'legacy'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {kind: 'subscription', namespaceName: 'sub', parentId: 'rg/ns/queues/q'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {namespaceName: '!'}})).rejects.toBeInstanceOf(ValidationError)
        expect(writes).toHaveLength(0)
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
        const adapter = new AzureServiceBusAdapter(client)
        await adapter.list()
        await adapter.create({values: {namespaceName: 'test-resource', resourceGroup: 'rg'}})
        await adapter.delete('rg/test-resource')
        const armPaths = paths.filter(path => path.startsWith('/subscriptions/') )
        expect(armPaths.length).toBeGreaterThan(2)
        expect(armPaths.every(path => path.startsWith('/subscriptions/selected-subscription/'))).toBe(true)
    } finally {
        if (previous === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
        else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = previous
    }
})

test('only ARM namespaces and topics qualify as child parents', async () => {
    const {adapter} = setup()
    await adapter.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}})
    const rows = await adapter.list()
    expect(rows.find(row => row.name === 'test-namespace')?.metadata.armChildParent).toBe(true)
    expect(rows.find(row => row.name === 'old-namespace')?.metadata.armChildParent).not.toBe(true)
    for (const field of adapter.schema().fields.filter(field => field.optionsFrom)) expect(field.optionsState).toBe('armChildParent')
})

test('does not expose ARM brokers from another subscription as legacy resources', async () => {
    const previous = process.env.FLOCI_AZURE_SUBSCRIPTION_ID
    process.env.FLOCI_AZURE_SUBSCRIPTION_ID = 'selected'
    const deletes: string[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        if (init.method === 'DELETE') deletes.push(path)
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'other'}, {subscriptionId: 'selected'}]})
        if (path.includes('/subscriptions/other/providers/')) return Response.json({value: [{id: '/subscriptions/other/resourceGroups/rg/providers/Microsoft.ServiceBus/namespaces/other-broker', name: 'other-broker'}]})
        if (path.includes('/subscriptions/selected/providers/')) return Response.json({value: []})
        if (path === '/account-servicebus/namespaces') return Response.json({namespaces: [{name: 'other-broker'}, {name: 'true-legacy'}]})
        if (path.startsWith('/account-servicebus/namespaces/')) return Response.json({name: path.split('/').at(-1)})
        return Response.json({value: []})
    }}
    try {
        const api = new AzureServiceBusAdapter(client)
        expect((await api.list()).map(row => row.name)).toEqual(['true-legacy'])
        expect(await api.get('other-broker')).toBeNull()
        await expect(api.delete('other-broker')).rejects.toBeInstanceOf(ValidationError)
        expect(deletes).toEqual([])
        await api.delete('true-legacy')
        expect(deletes).toEqual(['/account-servicebus/namespaces/true-legacy'])
    } finally {
        if (previous === undefined) delete process.env.FLOCI_AZURE_SUBSCRIPTION_ID
        else process.env.FLOCI_AZURE_SUBSCRIPTION_ID = previous
    }
})

describe('Service Bus review regressions', () => {
    test('serializes creates across adapter instances without replacing existing settings', async () => {
        const {adapter, client, writes} = setup()
        const original = client.fetch.bind(client)
        client.fetch = async (path, init, options) => path === '/account-servicebus/namespaces/test-namespace' && writes.length
            ? Response.json({name: 'test-namespace'})
            : original(path, init, options)
        const second = new AzureServiceBusAdapter(client)
        const results = await Promise.allSettled([
            adapter.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg', location: 'eastus'}}),
            second.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg', location: 'westeurope'}}),
        ])
        expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
        expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError)
        expect((results[1] as PromiseRejectedResult).reason.message).toBe('test-namespace already exists')
        expect(writes).toHaveLength(1)
        expect((await adapter.get('rg/test-namespace'))?.region).toBe('eastus')
    })

    test('names the management plane that owns a conflicting namespace name', async () => {
        const armNamespace = '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.ServiceBus/namespaces/arm-broker'
        const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path) {
            if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
            if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'rg'}, {name: 'other'}]})
            if (path.startsWith('/subscriptions/sub/providers/Microsoft.ServiceBus/namespaces?')) return Response.json({value: [{id: armNamespace, name: 'arm-broker'}]})
            if (path === '/account-servicebus/namespaces/arm-broker' || path === '/account-servicebus/namespaces/legacy-broker') return Response.json({name: path.split('/').at(-1)})
            return null
        }}
        const adapter = new AzureServiceBusAdapter(client)
        await expect(adapter.create({values: {namespaceName: 'arm-broker', resourceGroup: 'other'}})).rejects.toThrow('arm-broker already exists as an ARM namespace')
        await expect(adapter.create({values: {namespaceName: 'legacy-broker', resourceGroup: 'other'}})).rejects.toThrow('legacy-broker already exists in the legacy API')
    })

    test('finds the owning ARM namespace in a subscription on a later page', async () => {
        const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path) {
            if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}], nextLink: 'http://runtime/subscriptions?page=2'})
            if (path === '/subscriptions?page=2') return Response.json({value: [{subscriptionId: 'later'}]})
            if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'rg'}]})
            if (path.startsWith('/subscriptions/later/providers/Microsoft.ServiceBus/namespaces?')) return Response.json({value: [{id: '/subscriptions/later/resourceGroups/rg/providers/Microsoft.ServiceBus/namespaces/far-broker', name: 'far-broker'}]})
            if (path.startsWith('/subscriptions/sub/providers/Microsoft.ServiceBus/namespaces?')) return Response.json({value: []})
            if (path === '/account-servicebus/namespaces/far-broker') return Response.json({name: 'far-broker'})
            return null
        }}
        await expect(new AzureServiceBusAdapter(client).create({values: {namespaceName: 'far-broker', resourceGroup: 'rg'}})).rejects.toThrow('far-broker already exists as an ARM namespace')
    })

    test('keeps a known name clash a conflict when ownership cannot be read', async () => {
        const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path) {
            if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}, {subscriptionId: 'broken'}]})
            if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'rg'}]})
            if (path.startsWith('/subscriptions/broken/')) throw new RuntimeError('namespace listing failed')
            if (path.startsWith('/subscriptions/sub/providers/Microsoft.ServiceBus/namespaces?')) return Response.json({value: []})
            if (path === '/account-servicebus/namespaces/clash-broker') return Response.json({name: 'clash-broker'})
            return null
        }}
        const failure = await new AzureServiceBusAdapter(client).create({values: {namespaceName: 'clash-broker', resourceGroup: 'rg'}}).catch(error => error)
        expect(failure).toBeInstanceOf(ConflictError)
        expect(failure.message).toBe('clash-broker already exists')
    })

    test('releases failed creation locks so a retry can succeed', async () => {
        const {client, writes} = setup()
        let fail = true
        const original = client.fetch.bind(client)
        client.fetch = async (path, init, options) => {
            if (init.method === 'PUT' && fail) { fail = false; throw new RuntimeError('temporary write failure') }
            return original(path, init, options)
        }
        const adapter = new AzureServiceBusAdapter(client)
        const input = {values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}}
        await expect(adapter.create(input)).rejects.toBeInstanceOf(RuntimeError)
        expect((await adapter.create(input)).id).toBe('rg/test-namespace')
        expect(writes).toHaveLength(1)
    })

    test('accepts a resource group from a later page', async () => {
        const {client, writes} = setup()
        const original = client.fetch.bind(client)
        const pages: string[] = []
        client.fetch = async (path, init, options) => {
            if (path.includes('/resourceGroups?')) return Response.json({value: [{name: 'first'}], nextLink: 'http://runtime/groups-page-2'})
            if (path === '/groups-page-2') { pages.push(path); return Response.json({value: [{name: 'rg'}]}) }
            return original(path, init, options)
        }
        expect((await new AzureServiceBusAdapter(client).create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}})).id).toBe('rg/test-namespace')
        expect(pages).toHaveLength(1)
        expect(writes).toHaveLength(1)
    })

    for (const Failure of [NotFoundError, NotImplementedByRuntimeError]) {
        test(`retains legacy list, inspect and delete when ARM returns ${Failure.name}`, async () => {
            const {client} = setup()
            const original = client.fetch.bind(client)
            const deleted: string[] = []
            client.fetch = async (path, init, options) => {
                if (path.includes('/providers/Microsoft.ServiceBus/namespaces?')) throw new Failure('ARM unavailable')
                if (init.method === 'DELETE') deleted.push(path)
                return original(path, init, options)
            }
            const adapter = new AzureServiceBusAdapter(client)
            const rows = await adapter.list()
            expect(rows.map(row => row.name)).toEqual(['old-namespace'])
            expect(rows[0].metadata.childrenUnavailableReason).toContain('legacy API')
            expect((await adapter.get('old-namespace'))?.name).toBe('old-namespace')
            await adapter.delete('old-namespace')
            expect(deleted).toEqual(['/account-servicebus/namespaces/old-namespace'])
        })
    }

    test('preserves healthy entities and legacy namespaces when one child collection fails', async () => {
        const {adapter, client} = setup()
        await adapter.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}})
        await adapter.create({values: {kind: 'topic', namespaceName: 'healthy-topic', parentId: 'rg/test-namespace'}})
        const original = client.fetch.bind(client)
        client.fetch = async (path, init, options) => {
            if (path.includes('/queues?')) throw new RuntimeError('broker unavailable')
            return original(path, init, options)
        }
        const rows = await adapter.list()
        expect(rows.map(row => row.name)).toEqual(['test-namespace', 'healthy-topic', 'old-namespace'])
        expect(rows[0].metadata.queuesUnavailableReason).toBe('broker unavailable')
        const inspected = await adapter.get('rg/test-namespace')
        expect(inspected?.metadata.queuesUnavailableReason).toBe('broker unavailable')
        expect(inspected?.metadata.topics).toHaveLength(1)
    })

    test('propagates unexpected and access failures instead of treating them as missing ARM', async () => {
        for (const failure of [new AccessDeniedError('forbidden'), new RuntimeError('failed inventory'), new SyntaxError('invalid JSON')]) {
            const {client} = setup()
            const original = client.fetch.bind(client)
            client.fetch = async (path, init, options) => {
                if (path.includes('/providers/Microsoft.ServiceBus/namespaces?')) throw failure
                return original(path, init, options)
            }
            await expect(new AzureServiceBusAdapter(client).list()).rejects.toBe(failure)
        }
    })

    test('does not turn failure of a later ARM page into a legacy-only list', async () => {
        const {client} = setup()
        const original = client.fetch.bind(client)
        client.fetch = async (path, init, options) => {
            if (path.includes('/providers/Microsoft.ServiceBus/namespaces?')) return Response.json({value: [], nextLink: '/missing-page'})
            if (path === '/missing-page') throw new NotFoundError('page missing')
            return original(path, init, options)
        }
        await expect(new AzureServiceBusAdapter(client).list()).rejects.toBeInstanceOf(NotFoundError)
    })

    test('bounds discovery concurrency while preserving every topic and subscription', async () => {
        const {adapter, client} = setup()
        await adapter.create({values: {namespaceName: 'test-namespace', resourceGroup: 'rg'}})
        for (let i = 0; i < 12; i++) {
            await adapter.create({values: {kind: 'topic', namespaceName: `topic-${i}`, parentId: 'rg/test-namespace'}})
            await adapter.create({values: {kind: 'subscription', namespaceName: 'worker', parentId: `rg/test-namespace/topics/topic-${i}`}})
        }
        const original = client.fetch.bind(client)
        let active = 0
        let maximum = 0
        client.fetch = async (path, init, options) => {
            active++
            maximum = Math.max(maximum, active)
            try {
                await Bun.sleep(2)
                return await original(path, init, options)
            } finally { active-- }
        }
        const rows = await adapter.list()
        expect(rows.filter(row => row.type === 'servicebus-topic')).toHaveLength(12)
        expect(rows.filter(row => row.type === 'servicebus-subscription')).toHaveLength(12)
        expect(maximum).toBeGreaterThan(1)
        expect(maximum).toBeLessThanOrEqual(4)
    })
})

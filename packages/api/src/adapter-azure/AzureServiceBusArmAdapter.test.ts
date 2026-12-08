import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {AzureServiceBusAdapter} from './AzureServiceBusAdapter'
import {ValidationError} from '../cloud-spi/errors'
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
    return {adapter: new AzureServiceBusAdapter(client), writes}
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

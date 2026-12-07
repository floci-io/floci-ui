import {describe, expect, test} from 'bun:test'
import {AzureServiceBusAdapter} from './AzureServiceBusAdapter'
import {ValidationError} from '../cloud-spi/errors'
import type {AzureRuntimeClient} from '../azure'

const namespace = '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.ServiceBus/namespaces/test-namespace'
function setup() {
    const records = new Map<string, Record<string, unknown>>()
    const writes: {path: string; body: unknown}[] = []
    const client: AzureRuntimeClient = {endpoint: 'http://runtime', accountName: 'account', async fetch(path, init) {
        if (path === '/subscriptions') return Response.json({value: [{subscriptionId: 'sub'}]})
        if (path.startsWith('/account-servicebus')) return Response.json({namespaces: [{name: 'old-namespace', mocked: true}]})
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

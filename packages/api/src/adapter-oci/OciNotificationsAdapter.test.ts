import {afterEach, describe, expect, test} from 'bun:test'
import {OciNotificationsAdapter} from './OciNotificationsAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const topic = {
    topicId: 'ocid1.onstopic.oc1.iad.alerts',
    name: 'alerts',
    shortTopicId: 'abc123',
    compartmentId: compartment,
    lifecycleState: 'ACTIVE',
    description: 'ops alerts',
    timeCreated: '2026-12-16T20:41:32.021Z',
    apiEndpoint: 'http://localhost:4599',
}
const subscription = {
    id: 'ocid1.onssubscription.oc1.iad.hook',
    topicId: topic.topicId,
    protocol: 'HTTPS',
    endpoint: 'https://example.com/hook',
    lifecycleState: 'PENDING',
    compartmentId: compartment,
    createdTime: 1797453692140,
    deliverPolicy: '{"backoffRetryPolicy":{"maxRetryDuration":7200000,"policyType":"EXPONENTIAL"}}',
}

interface Call {
    path: string
    init: RequestInit
}

function setup(reply: (path: string, init: RequestInit) => Response) {
    const calls: Call[] = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const path = String(url).replace('http://runtime', '')
        calls.push({path, init})
        return reply(path, init)
    }) as unknown as typeof fetch
    return {calls, adapter: new OciNotificationsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

describe('OCI Notifications', () => {
    test('lists topics and subscriptions, naming each subscription topic', async () => {
        const {adapter, calls} = setup((path) => Response.json(path.startsWith('/20181201/topics') ? [topic] : [subscription]))

        const rows = await adapter.list()

        expect(rows.map((row) => [row.type, row.name, row.status])).toEqual([
            ['topic', 'alerts', 'ACTIVE'],
            ['subscription', 'https://example.com/hook', 'PENDING'],
        ])
        expect(rows[1].metadata).toMatchObject({topicName: 'alerts', protocol: 'HTTPS', topicId: topic.topicId})
        expect(rows[1].createdAt).toBe(new Date(1797453692140).toISOString())
        expect(calls.every((call) => call.path.includes(`compartmentId=${encodeURIComponent(compartment)}`))).toBe(true)
    })

    test('filters by kind and search, and an empty tenancy stays empty', async () => {
        const {adapter, calls} = setup((path) => Response.json(path.startsWith('/20181201/topics') ? [topic] : [subscription]))

        expect((await adapter.list({filters: {kind: 'topic'}})).map((row) => row.type)).toEqual(['topic'])
        expect(calls.some((call) => call.path.startsWith('/20181201/subscriptions'))).toBe(false)
        expect((await adapter.list({filters: {kind: 'subscription'}})).map((row) => row.type)).toEqual(['subscription'])
        expect(await adapter.list({search: 'missing'})).toEqual([])
        await expect(adapter.list({filters: {kind: 'queue'}})).rejects.toBeInstanceOf(ValidationError)

        const empty = setup(() => Response.json([]))
        expect(await empty.adapter.list()).toEqual([])
    })

    test('inspecting a topic lists its subscriptions and their state', async () => {
        const {adapter, calls} = setup((path) => Response.json(path.startsWith('/20181201/subscriptions') ? [subscription] : topic))

        const resource = await adapter.get(topic.topicId)

        expect(resource?.metadata.subscriptions).toEqual([
            {id: subscription.id, protocol: 'HTTPS', endpoint: 'https://example.com/hook', state: 'PENDING'},
        ])
        expect(resource?.metadata.subscriptionCount).toBe(1)
        expect(calls[1].path).toContain(`topicId=${encodeURIComponent(topic.topicId)}`)
    })

    test('inspects a subscription and a missing resource is null', async () => {
        const {adapter} = setup((path) => Response.json(path.includes('/subscriptions/') ? subscription : topic))
        const resource = await adapter.get(subscription.id)
        expect(resource).toMatchObject({type: 'subscription', status: 'PENDING', metadata: {topicName: 'alerts'}})

        const missing = setup(() => Response.json({code: 'NotAuthorizedOrNotFound', message: 'not found'}, {status: 404}))
        expect(await missing.adapter.get(topic.topicId)).toBeNull()
        await expect(missing.adapter.get('nope')).rejects.toBeInstanceOf(ValidationError)
    })

    test('creates a topic in the tenancy', async () => {
        const {adapter, calls} = setup(() => Response.json(topic))

        const created = await adapter.create({values: {kind: 'topic', name: ' alerts ', description: ' ops alerts '}})

        expect(calls[0].init.method).toBe('POST')
        expect(calls[0].path).toBe('/20181201/topics')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({name: 'alerts', compartmentId: compartment, description: 'ops alerts'})
        expect(created).toMatchObject({id: topic.topicId, type: 'topic', status: 'ACTIVE'})
    })

    test('a taken topic name is a conflict', async () => {
        const {adapter} = setup(() => Response.json({code: 'Conflict', message: 'A topic named alerts already exists'}, {status: 409}))
        await expect(adapter.create({values: {kind: 'topic', name: 'alerts'}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('creates an HTTPS or function subscription on a topic', async () => {
        const {adapter, calls} = setup((path) => Response.json(path === '/20181201/subscriptions' ? subscription : topic))

        const created = await adapter.create({
            values: {kind: 'subscription', topicId: topic.topicId, protocol: 'HTTPS', endpoint: ' https://example.com/hook '},
        })

        expect(calls[0].path).toBe('/20181201/subscriptions')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({
            topicId: topic.topicId,
            compartmentId: compartment,
            protocol: 'HTTPS',
            endpoint: 'https://example.com/hook',
        })
        expect(created).toMatchObject({type: 'subscription', status: 'PENDING', metadata: {topicName: 'alerts'}})

        await adapter.create({values: {kind: 'subscription', topicId: topic.topicId, protocol: 'ORACLE_FUNCTIONS', endpoint: 'ocid1.fnfunc.oc1..fn'}})
        expect(JSON.parse(String(calls[2].init.body)).protocol).toBe('ORACLE_FUNCTIONS')
    })

    test('a created subscription is returned when the topic lookup fails', async () => {
        const {adapter} = setup((path) => path.startsWith('/20181201/topics')
            ? new Response('boom', {status: 500})
            : Response.json(subscription))

        const created = await adapter.create({values: {kind: 'subscription', topicId: topic.topicId, endpoint: 'https://example.com/hook'}})
        const inspected = await adapter.get(subscription.id)

        expect(created).toMatchObject({id: subscription.id, metadata: {topicName: null, topicId: topic.topicId}})
        expect(inspected).toMatchObject({id: subscription.id, metadata: {topicName: null}})
    })

    test('a subscription names its topic as parent so a bulk delete removes it first', async () => {
        const {adapter} = setup((path) => Response.json(path.startsWith('/20181201/topics') ? [topic] : [subscription]))

        const items = await adapter.list()

        expect(items.find((item) => item.type === 'subscription')?.metadata.parentId).toBe(topic.topicId)
    })

    test('the runtime endpoint check reaches the caller', async () => {
        const {adapter} = setup(() => Response.json({code: 'InvalidParameter', message: 'endpoint must be an email address, got nope'}, {status: 400}))
        await expect(
            adapter.create({values: {kind: 'subscription', topicId: topic.topicId, protocol: 'EMAIL', endpoint: 'nope'}}),
        ).rejects.toThrow('endpoint must be an email address, got nope')
    })

    test('rejects invalid input before a request', async () => {
        const {adapter, calls} = setup(() => Response.json({}))
        const invalid = [
            {kind: 'queue', name: 'alerts'},
            {kind: 'topic'},
            {kind: 'topic', name: 'bad name'},
            {kind: 'subscription', endpoint: 'https://example.com/hook'},
            {kind: 'subscription', topicId: 'ocid1.vcn.oc1..x', endpoint: 'https://example.com/hook'},
            {kind: 'subscription', topicId: topic.topicId, protocol: 'SMS', endpoint: '+15550100'},
            {kind: 'subscription', topicId: topic.topicId, protocol: 'HTTPS'},
        ]

        for (const values of invalid) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('deletes a topic or a subscription by its OCID', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204}))

        await adapter.delete(topic.topicId)
        await adapter.delete(subscription.id)

        expect(calls.map((call) => [call.init.method, call.path])).toEqual([
            ['DELETE', `/20181201/topics/${topic.topicId}`],
            ['DELETE', `/20181201/subscriptions/${subscription.id}`],
        ])
        await expect(adapter.delete('ocid1.vcn.oc1..x')).rejects.toBeInstanceOf(ValidationError)
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = new OciNotificationsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1')).schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual(schema.actions)
        expect(schema.fields.find((field) => field.name === 'topicId')?.optionsFrom).toBe('topic')
    })
})

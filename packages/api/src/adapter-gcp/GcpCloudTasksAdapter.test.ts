import {afterEach, describe, expect, test} from 'bun:test'
import {GcpCloudTasksAdapter} from './GcpCloudTasksAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4588'
const QUEUES = '/v2/projects/floci-local/locations/us-central1/queues'

afterEach(() => {
    globalThis.fetch = originalFetch
})

interface Sent {
    method: string
    url: string
    body?: Record<string, unknown>
}

function record(respond: (sent: Sent) => Response): Sent[] {
    const calls: Sent[] = []
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const sent = {
            method: init?.method ?? 'GET',
            url: String(input).replace(ENDPOINT, ''),
            body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
        }
        calls.push(sent)
        return respond(sent)
    }) as unknown as typeof fetch
    return calls
}

function adapter(): GcpCloudTasksAdapter {
    return new GcpCloudTasksAdapter(new GcpRestRuntimeClient(ENDPOINT, 'floci-local', 'us-central1'))
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}})
}

const queue = {
    name: 'projects/floci-local/locations/us-central1/queues/emails',
    state: 'RUNNING',
    rateLimits: {maxDispatchesPerSecond: 500, maxBurstSize: 500, maxConcurrentDispatches: 1000},
    retryConfig: {maxAttempts: 100},
}

describe('GcpCloudTasksAdapter', () => {
    test('lists queues with state and rate limits across pages', async () => {
        const calls = record((sent) =>
            sent.url.includes('pageToken=n') ? json({queues: [{...queue, name: `${queue.name}-2`, state: 'PAUSED'}]}) : json({queues: [queue], nextPageToken: 'n'}),
        )

        const rows = await adapter().list()

        expect(rows.map((row) => [row.id, row.status, row.metadata.maxDispatchesPerSecond, row.region])).toEqual([
            ['emails', 'RUNNING', 500, 'us-central1'],
            ['emails-2', 'PAUSED', 500, 'us-central1'],
        ])
        expect(calls.map((call) => call.url)).toEqual([QUEUES, `${QUEUES}?pageToken=n`])
    })

    test('an empty location stays empty', async () => {
        record(() => json({}))
        expect(await adapter().list()).toEqual([])
    })

    test('inspect lists pending tasks without headers, body, credentials or query', async () => {
        record((sent) =>
            sent.url.endsWith('/tasks')
                ? json({
                      tasks: [
                          {
                              name: `${queue.name}/tasks/t1`,
                              httpRequest: {url: 'https://bob:pw@example.com/run?sig=abc', httpMethod: 'POST', headers: {Authorization: 'Bearer s3'}, body: 'c2VjcmV0'},
                              scheduleTime: '2026-12-16T21:24:24Z',
                          },
                      ],
                  })
                : json(queue),
        )

        const resource = await adapter().get('emails')

        expect(resource?.metadata.pendingTaskCount).toBe(1)
        expect(resource?.metadata.tasks).toEqual([
            {id: 't1', method: 'POST', url: 'https://example.com/run', scheduleTime: '2026-12-16T21:24:24Z', createTime: null, dispatchCount: 0, responseCount: 0},
        ])
        const serialized = JSON.stringify(resource)
        for (const secret of ['Bearer', 'c2VjcmV0', 'sig=abc', 'bob', 'pw@']) expect(serialized).not.toContain(secret)
    })

    test('a missing queue is null', async () => {
        record(() => json({error: {code: 404, message: 'Queue not found'}}, 404))
        expect(await adapter().get('ghost')).toBeNull()
    })

    test('creates a queue, sending only the limits given', async () => {
        const calls = record(() => json(queue))

        await adapter().create({values: {name: ' emails '}})
        await adapter().create({values: {name: 'emails', maxDispatchesPerSecond: '2.5', maxConcurrentDispatches: '10'}})

        expect(calls[0]).toMatchObject({method: 'POST', url: QUEUES, body: {name: queue.name}})
        expect(calls[0].body).toEqual({name: queue.name})
        expect(calls[1].body).toEqual({name: queue.name, rateLimits: {maxDispatchesPerSecond: 2.5, maxConcurrentDispatches: 10}})
    })

    test('a taken queue name is a conflict', async () => {
        record(() => json({error: {code: 409, message: 'Queue already exists'}}, 409))
        await expect(adapter().create({values: {name: 'emails'}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('rejects invalid input before a request', async () => {
        const calls = record(() => json({}))
        const invalid = [
            {},
            {name: 'bad name'},
            {name: 'a'.repeat(101)},
            {name: 'q', maxDispatchesPerSecond: '0'},
            {name: 'q', maxDispatchesPerSecond: '501'},
            {name: 'q', maxConcurrentDispatches: '1.5'},
            {name: 'q', maxConcurrentDispatches: '5001'},
        ]
        for (const values of invalid) {
            await expect(adapter().create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        await expect(adapter().update('emails', {values: {state: 'disabled'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('pauses, resumes, purges and deletes', async () => {
        const calls = record((sent) => json({...queue, state: sent.url.endsWith(':pause') ? 'PAUSED' : 'RUNNING'}))

        expect((await adapter().update('emails', {values: {state: 'paused'}})).status).toBe('PAUSED')
        expect((await adapter().update('emails', {values: {state: 'running'}})).status).toBe('RUNNING')
        await adapter().purgeQueue('emails')
        await adapter().delete('emails')

        expect(calls.map((call) => [call.method, call.url])).toEqual([
            ['POST', `${QUEUES}/emails:pause`],
            ['POST', `${QUEUES}/emails:resume`],
            ['POST', `${QUEUES}/emails:purge`],
            ['DELETE', `${QUEUES}/emails`],
        ])
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = adapter().schema()
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual([...schema.actions, 'purgeQueue'])
    })
    test('shows the method and path of an App Engine task without its query', async () => {
        record((sent) =>
            sent.url.endsWith('/tasks')
                ? json({tasks: [{name: `${queue.name}/tasks/ae1`, appEngineHttpRequest: {httpMethod: 'POST', relativeUri: '/work?token=abc#x', headers: {Authorization: 'x'}}}]})
                : json(queue),
        )

        const resource = await adapter().get('emails')

        expect(resource?.metadata.tasks).toMatchObject([{id: 'ae1', method: 'POST', url: '/work'}])
        expect(JSON.stringify(resource)).not.toContain('token')
    })
})

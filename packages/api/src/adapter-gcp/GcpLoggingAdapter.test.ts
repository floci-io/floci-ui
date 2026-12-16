import {AccessDeniedError, NotFoundError, NotImplementedByRuntimeError, RateLimitedError, RuntimeError, RuntimeUnavailableError} from '../cloud-spi/errors'
import {CloudProxyService} from '../service/CloudProxyService'
import {CloudAdapterRegistry} from '../registry/CloudAdapterRegistry'
import {afterEach, describe, expect, test} from 'bun:test'
import {GcpRestRuntimeClient} from '../gcp'
import {GcpLoggingAdapter} from './GcpLoggingAdapter'

const originalFetch = globalThis.fetch
const endpoint = 'http://localhost:4588'
const logName = 'projects/floci-local/logs/app%2Fworker'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): GcpLoggingAdapter {
    return new GcpLoggingAdapter(new GcpRestRuntimeClient(endpoint, 'floci-local', 'us-central1'))
}

describe('GcpLoggingAdapter', () => {
    test('lists project logs and decodes their display names', async () => {
        const paths: string[] = []
        globalThis.fetch = (async (url: RequestInfo | URL) => {
            paths.push(String(url))
            return new Response(JSON.stringify({logNames: [logName]}))
        }) as unknown as typeof fetch

        expect((await adapter().list({filters: {kind: 'logs'}})).map(({id, name}) => ({id, name}))).toEqual([
            {id: logName, name: 'app/worker'},
        ])
        expect(paths).toEqual([`${endpoint}/v2/projects/floci-local/logs`])
        expect(await adapter().list({filters: {kind: 'logs'}, search: 'worker'})).toHaveLength(1)
        expect(await adapter().list({filters: {kind: 'logs'}, search: 'other'})).toEqual([])
    })

    test('returns an empty state for a project without logs', async () => {
        globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
        await expect(adapter().list({filters: {kind: 'logs'}})).resolves.toEqual([])
        await expect(adapter().get(logName)).resolves.toBeNull()
    })

    test('finds and searches logs returned on later pages', async () => {
        const laterLog = 'projects/floci-local/logs/audit'
        const paths: string[] = []
        globalThis.fetch = (async (url: RequestInfo | URL) => {
            paths.push(String(url))
            const page = new URL(String(url)).searchParams.get('pageToken')
            return new Response(JSON.stringify(page === 'page-2'
                ? {logNames: [laterLog]}
                : {logNames: [logName], nextPageToken: 'page-2'}))
        }) as unknown as typeof fetch

        expect((await adapter().list({filters: {kind: 'logs'}, search: 'audit'})).map((log) => log.id)).toEqual([laterLog])
        expect((await adapter().get(laterLog))?.name).toBe('audit')
        expect(paths).toEqual([
            `${endpoint}/v2/projects/floci-local/logs`,
            `${endpoint}/v2/projects/floci-local/logs?pageToken=page-2`,
            `${endpoint}/v2/projects/floci-local/logs`,
            `${endpoint}/v2/projects/floci-local/logs?pageToken=page-2`,
        ])
    })

    test('reads entries with the project and exact log filter, preserving pagination', async () => {
        const calls: Array<{url: string; body: Record<string, unknown>}> = []
        globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
            calls.push({url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown>})
            return new Response(JSON.stringify({
                entries: [{insertId: 'event-1', timestamp: '2026-10-17T01:02:03Z', severity: 'ERROR', textPayload: 'failed'}],
                nextPageToken: 'next-page',
            }))
        }) as unknown as typeof fetch

        const page = await adapter().items.listItems(logName, {limit: 20, cursor: 'first-page'})
        expect(calls).toEqual([{url: `${endpoint}/v2/entries:list`, body: {
            resourceNames: ['projects/floci-local'],
            filter: `logName="${logName}"`,
            orderBy: 'timestamp desc',
            pageSize: 20,
            pageToken: 'first-page',
        }}])
        expect(page.nextCursor).toBe('next-page')
        expect(page.items[0]).toMatchObject({
            id: 'event-1',
            timestamp: '2026-10-17T01:02:03Z',
            body: {message: 'failed', severity: 'ERROR'},
        })
    })

    test('filters by severity and time, and maps structured payloads', async () => {
        let body: Record<string, unknown> = {}
        globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
            body = JSON.parse(String(init?.body)) as Record<string, unknown>
            return new Response(JSON.stringify({entries: [{insertId: 'json-1', jsonPayload: {requestId: 7}, severity: 'WARNING'}]}))
        }) as unknown as typeof fetch

        const query = 'severity>=WARNING AND timestamp>="2026-10-17T00:00:00.000Z"'
        const page = await adapter().items.queryItems!(logName, query)
        expect(body.filter).toBe(`logName="${logName}" AND ${query}`)
        expect(page.nextCursor).toBeNull()
        expect(page.items[0].body).toEqual({message: '{"requestId":7}', severity: 'WARNING', jsonPayload: {requestId: 7}})
    })

    test('rejects a cross-project log or unsupported filter clause', async () => {
        await expect(adapter().items.listItems('projects/other/logs/app')).rejects.toThrow('configured GCP project')
        expect(() => adapter().items.queryItems!(logName, 'logName="projects/other/logs/app"')).toThrow('Only severity')
    })
})

describe('project log sinks', () => {
    function sinksRuntime() {
        const sinks = new Map<string, Record<string, unknown>>()
        const calls: {method: string; path: string; body?: Record<string, unknown>}[] = []
        globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
            const parsed = new URL(String(url)); const path = parsed.pathname; const method = init.method ?? 'GET'
            const body = init.body ? JSON.parse(String(init.body)) : undefined
            calls.push({method, path: path + parsed.search, body})
            if (path.endsWith('/logs')) return Response.json({logNames: [logName]})
            const name = decodeURIComponent(path.split('/').at(-1)!)
            if (method === 'POST') { const sink = {...body, writerIdentity: 'serviceAccount:writer'}; sinks.set(body.name, sink); return Response.json(sink) }
            if (method === 'PATCH') { const sink = {...sinks.get(name), ...body}; sinks.set(name, sink); return Response.json(sink) }
            if (method === 'DELETE') { sinks.delete(name); return Response.json({}) }
            if (path.endsWith('/sinks')) return Response.json({sinks: [...sinks.values()]})
            return sinks.has(name) ? Response.json(sinks.get(name)) : Response.json({error: {message: 'Not found'}}, {status: 404})
        }) as unknown as typeof fetch
        return calls
    }
    test('creates, lists alongside logs, inspects, disables and deletes a sink', async () => {
        const calls = sinksRuntime(); const api = adapter()
        const sink = await api.create({values: {name: 'errors', destination: 'pubsub.googleapis.com/projects/floci-local/topics/errors', filter: 'severity>=ERROR'}})
        expect(sink.id).toBe('projects/floci-local/sinks/errors')
        expect((await api.list()).map(row => row.type)).toEqual(['log-group', 'log-sink'])
        expect((await api.list({filters: {kind: 'sinks'}}))[0].metadata.writerIdentity).toBe('serviceAccount:writer')
        expect((await api.get(sink.id))?.metadata.filter).toBe('severity>=ERROR')
        expect((await api.update(sink.id, {values: {disabled: 'true'}})).status).toBe('DISABLED')
        expect(calls.find(call => call.method === 'PATCH')).toMatchObject({path: '/v2/projects/floci-local/sinks/errors?updateMask=disabled&uniqueWriterIdentity=true', body: {disabled: true}})
        await api.delete(sink.id); expect(await api.get(sink.id)).toBeNull()
    })
    test('empty sinks stay empty and logs remain read-only', async () => {
        sinksRuntime(); const api = adapter()
        expect(await api.list({filters: {kind: 'sinks'}})).toEqual([])
        await expect(api.update(logName, {values: {disabled: true}})).rejects.toThrow('configured GCP project')
        await expect(api.delete(logName)).rejects.toThrow('not available')
        await expect(api.items.listItems('projects/floci-local/sinks/errors')).rejects.toThrow('Log name')
    })
    test('preserves runtime validation errors', async () => {
        globalThis.fetch = (async () => Response.json({error: {message: 'Unsupported destination'}}, {status: 400})) as unknown as typeof fetch
        await expect(adapter().create({values: {name: 'bad', destination: 'invalid'}})).rejects.toThrow('Unsupported destination')
    })
    test('follows sink pagination', async () => {
        globalThis.fetch = (async (url: string) => Response.json(String(url).includes('pageToken=next') ? {sinks: [{name: 'later'}]} : {nextPageToken: 'next'})) as unknown as typeof fetch
        expect((await adapter().list({filters: {kind: 'sinks'}}))[0].name).toBe('later')
    })
})

for (const [writer, unique] of [['serviceAccount:cloud-logs@system.gserviceaccount.com', false], ['serviceAccount:service-123@gcp-sa-logging.iam.gserviceaccount.com', true]] as const) {
    test(`preserves the existing sink writer (${unique ? 'unique' : 'legacy'}) during a state change`, async () => {
        const patches: string[] = []
        globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
            if (init.method === 'PATCH') patches.push(String(url))
            return Response.json({name: 'existing', writerIdentity: writer, disabled: init.method === 'PATCH'})
        }) as unknown as typeof fetch
        expect((await adapter().update('projects/floci-local/sinks/existing', {values: {disabled: true}})).status).toBe('DISABLED')
        expect(new URL(patches[0]).searchParams.get('uniqueWriterIdentity')).toBe(unique ? 'true' : null)
        expect(new URL(patches[0]).searchParams.get('updateMask')).toBe('disabled')
    })
}

test('creates a unique writer for cross-project destinations', async () => {
    let requested = ''
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        requested = String(url)
        return Response.json({...JSON.parse(String(init.body)), writerIdentity: 'serviceAccount:unique'})
    }) as unknown as typeof fetch
    const resource = await adapter().create({values: {name: 'cross', destination: 'pubsub.googleapis.com/projects/another/topics/audit'}})
    expect(new URL(requested).searchParams.get('uniqueWriterIdentity')).toBe('true')
    expect(resource.metadata.writerIdentity).toBe('serviceAccount:unique')
})

describe('Cloud Logging compatibility regressions', () => {
    for (const status of [404, 501]) {
        test(`default list and service health retain logs when sinks return HTTP${status}`, async () => {
            const paths: string[] = []
            globalThis.fetch = (async (url: string) => {
                paths.push(String(url))
                return String(url).includes('/sinks')
                    ? Response.json({error: {message: 'Sink collection unsupported'}}, {status})
                    : Response.json({logNames: [logName]})
            }) as unknown as typeof fetch
            const api = adapter()
            expect((await api.list()).map(row => row.id)).toEqual([logName])
            const service = new CloudProxyService(new CloudAdapterRegistry([api]))
            expect((await service.serviceStatus('gcp', 'logs')).runtime).toBe('reachable')
            expect(paths).toEqual([
                `${endpoint}/v2/projects/floci-local/logs`,
                `${endpoint}/v2/projects/floci-local/sinks?pageSize=100`,
                `${endpoint}/v2/projects/floci-local/logs?pageSize=1`,
            ])
        })
        test(`explicit sink listing and creation explain the upgrade for HTTP${status}`, async () => {
            globalThis.fetch = (async () => Response.json({error: {message: 'Unsupported'}}, {status})) as unknown as typeof fetch
            await expect(adapter().list({filters: {kind: 'sinks'}})).rejects.toBeInstanceOf(NotImplementedByRuntimeError)
            await expect(adapter().list({filters: {kind: 'sinks'}})).rejects.toThrow('Floci-GCP 0.12.0 or newer')
            await expect(adapter().create({values: {name: 'sink', destination: 'pubsub.googleapis.com/projects/floci-local/topics/errors'}})).rejects.toBeInstanceOf(NotImplementedByRuntimeError)
            if (status === 404) expect(await adapter().get('projects/floci-local/sinks/missing')).toBeNull()
            else await expect(adapter().get('projects/floci-local/sinks/missing')).rejects.toBeInstanceOf(NotImplementedByRuntimeError)
        })
    }
    test('does not hide auth, throttling or server errors from sink discovery', async () => {
        for (const [status, Failure] of [[403, AccessDeniedError], [429, RateLimitedError], [500, RuntimeError], [503, RuntimeUnavailableError]] as const) {
            globalThis.fetch = (async (url: string) => String(url).includes('/sinks')
                ? Response.json({error: {message: 'Runtime failed'}}, {status})
                : Response.json({logNames: [logName]})) as unknown as typeof fetch
            await expect(adapter().list()).rejects.toBeInstanceOf(Failure)
            await expect(adapter().list({filters: {kind: 'sinks'}})).rejects.toBeInstanceOf(Failure)
        }
    })
    test('does not turn transport errors into unsupported collections', async () => {
        globalThis.fetch = (async (url: string) => {
            if (String(url).includes('/sinks')) throw new TypeError('connection refused')
            return Response.json({logNames: [logName]})
        }) as unknown as typeof fetch
        await expect(adapter().list()).rejects.toBeInstanceOf(RuntimeUnavailableError)
    })
    test('does not return partial inventory when a later sink page fails', async () => {
        for (const [status, Failure] of [[404, NotFoundError], [501, NotImplementedByRuntimeError]] as const) {
            globalThis.fetch = (async (url: string) => {
                const path = String(url)
                if (path.includes('/logs')) return Response.json({logNames: [logName]})
                return path.includes('pageToken=next')
                    ? Response.json({error: {message: 'Missing later page'}}, {status})
                    : Response.json({sinks: [{name: 'first'}], nextPageToken: 'next'})
            }) as unknown as typeof fetch
            await expect(adapter().list()).rejects.toBeInstanceOf(Failure)
        }
    })
    test('health propagates errors from the actual logs endpoint', async () => {
        globalThis.fetch = (async () => Response.json({error: {message: 'No permission'}}, {status: 403})) as unknown as typeof fetch
        await expect(adapter().health()).rejects.toBeInstanceOf(AccessDeniedError)
    })
})

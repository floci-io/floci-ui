import {afterEach, describe, expect, test} from 'bun:test'
import {GcpServiceUsageAdapter} from './GcpServiceUsageAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4588'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): GcpServiceUsageAdapter {
    return new GcpServiceUsageAdapter(new GcpRestRuntimeClient(ENDPOINT, 'floci-local', 'us-central1'))
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status})

/** Shape captured from floci/floci-gcp 0.16.0. */
function service(name: string, state = 'ENABLED', extra: Record<string, unknown> = {}) {
    return {name: `projects/floci-local/services/${name}`, config: {name}, state, parent: 'projects/floci-local', ...extra}
}

interface Call {
    method: string
    path: string
    query: URLSearchParams
}

/** An in-memory Service Usage: state per name, listing only what has been tracked. */
function mockRuntime(initial: Record<string, string> = {}, pages?: unknown[]): Call[] {
    const state = new Map(Object.entries(initial))
    const calls: Call[] = []
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const parsed = new URL(String(url))
        const method = init?.method ?? 'GET'
        calls.push({method, path: parsed.pathname, query: parsed.searchParams})

        const list = parsed.pathname.match(/^\/v1\/projects\/([^/]+)\/services$/)
        if (list) {
            if (pages) return json(pages[Number(parsed.searchParams.get('pageToken') ?? 0)])
            const filter = parsed.searchParams.get('filter')
            const wanted = filter?.replace('state:', '')
            return json({services: [...state].filter(([, s]) => !wanted || s === wanted).map(([n, s]) => service(n, s))})
        }
        const one = parsed.pathname.match(/^\/v1\/projects\/[^/]+\/services\/([^:/]+)(?::(enable|disable))?$/)
        if (!one) throw new Error(`unexpected request ${method} ${parsed.pathname}`)
        const [, name, verb] = one
        if (verb === 'enable') state.set(name, 'ENABLED')
        else if (verb === 'disable') {
            if (state.get(name) !== 'ENABLED') return json({error: {code: 400, status: 'FAILED_PRECONDITION', message: 'not enabled'}}, 400)
            state.set(name, 'DISABLED')
        }
        if (verb) return json({done: true, response: {service: service(name, state.get(name))}})
        return json(service(name, state.get(name) ?? 'DISABLED'))
    }) as unknown as typeof fetch
    return calls
}

describe('GcpServiceUsageAdapter list and get', () => {
    test('lists the tracked APIs with their state and project', async () => {
        mockRuntime({'run.googleapis.com': 'ENABLED', 'pubsub.googleapis.com': 'DISABLED'})

        const resources = await adapter().list()

        expect(resources.map((r) => [r.id, r.status])).toEqual([
            ['run.googleapis.com', 'ENABLED'],
            ['pubsub.googleapis.com', 'DISABLED'],
        ])
        expect(resources[0]).toMatchObject({service: 'serviceusage', type: 'api', createdAt: null, metadata: {project: 'floci-local', title: null}})
    })

    test('lists nothing when no API has been tracked', async () => {
        mockRuntime()

        expect(await adapter().list()).toEqual([])
    })

    test('filters by state through the runtime filter', async () => {
        const calls = mockRuntime({'run.googleapis.com': 'ENABLED', 'pubsub.googleapis.com': 'DISABLED'})

        const resources = await adapter().list({filters: {state: 'DISABLED'}})

        expect(resources.map((r) => r.id)).toEqual(['pubsub.googleapis.com'])
        expect(calls[0].query.get('filter')).toBe('state:DISABLED')
    })

    test('filters by search on the name', async () => {
        mockRuntime({'run.googleapis.com': 'ENABLED', 'pubsub.googleapis.com': 'ENABLED'})

        expect((await adapter().list({search: 'PUB'})).map((r) => r.id)).toEqual(['pubsub.googleapis.com'])
    })

    test('rejects a state the runtime does not know', async () => {
        mockRuntime()

        await expect(adapter().list({filters: {state: 'BROKEN'}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('follows the page token', async () => {
        const calls = mockRuntime({}, [
            {services: [service('a.googleapis.com')], nextPageToken: '1'},
            {services: [service('b.googleapis.com')]},
        ])

        expect((await adapter().list()).map((r) => r.id)).toEqual(['a.googleapis.com', 'b.googleapis.com'])
        expect(calls).toHaveLength(2)
    })

    test('stops on a pagination loop', async () => {
        mockRuntime({}, [{services: [], nextPageToken: '0'}])

        await expect(adapter().list()).rejects.toBeInstanceOf(RuntimeError)
    })

    test('shows a title only when the runtime sends one', async () => {
        globalThis.fetch = (async () => json(service('run.googleapis.com', 'ENABLED', {config: {name: 'run.googleapis.com', title: 'Cloud Run Admin API'}}))) as unknown as typeof fetch

        expect((await adapter().get('run.googleapis.com'))?.metadata.title).toBe('Cloud Run Admin API')
    })

    test('inspects an API the runtime has not tracked as disabled', async () => {
        mockRuntime()

        expect((await adapter().get('run.googleapis.com'))?.status).toBe('DISABLED')
    })

    test('returns null when the runtime answers 404', async () => {
        globalThis.fetch = (async () => new Response('', {status: 404})) as unknown as typeof fetch

        expect(await adapter().get('run.googleapis.com')).toBeNull()
    })

    test('rejects a name that is not an API name', async () => {
        mockRuntime()

        await expect(adapter().get('Run API')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().get('../x')).rejects.toBeInstanceOf(ValidationError)
    })
})

describe('GcpServiceUsageAdapter enable and disable', () => {
    test('create enables the named API', async () => {
        const calls = mockRuntime()

        const created = await adapter().create({values: {service: 'run.googleapis.com'}})

        expect(created.status).toBe('ENABLED')
        expect(calls.find((c) => c.method === 'POST')?.path).toBe('/v1/projects/floci-local/services/run.googleapis.com:enable')
    })

    test('enabling an API that is already enabled sends nothing', async () => {
        const calls = mockRuntime({'run.googleapis.com': 'ENABLED'})

        const created = await adapter().create({values: {service: 'run.googleapis.com'}})

        expect(created.status).toBe('ENABLED')
        expect(calls.some((c) => c.method === 'POST')).toBe(false)
    })

    test('update disables an enabled API', async () => {
        const calls = mockRuntime({'run.googleapis.com': 'ENABLED'})

        const updated = await adapter().update('run.googleapis.com', {values: {state: 'DISABLED'}})

        expect(updated.status).toBe('DISABLED')
        expect(calls.find((c) => c.method === 'POST')?.path).toContain(':disable')
    })

    test('update enables a disabled API', async () => {
        mockRuntime({'run.googleapis.com': 'DISABLED'})

        expect((await adapter().update('run.googleapis.com', {values: {state: 'ENABLED'}})).status).toBe('ENABLED')
    })

    test('disabling an API that is not enabled is left alone instead of failing', async () => {
        const calls = mockRuntime({'pubsub.googleapis.com': 'DISABLED'})

        const updated = await adapter().update('pubsub.googleapis.com', {values: {state: 'DISABLED'}})

        expect(updated.status).toBe('DISABLED')
        expect(calls.some((c) => c.method === 'POST')).toBe(false)
    })

    test('rejects an unknown state and an invalid name', async () => {
        mockRuntime()

        await expect(adapter().update('run.googleapis.com', {values: {state: 'ON'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {service: 'NOT AN API'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('an operation that reports an error is surfaced', async () => {
        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
            init?.method === 'POST'
                ? json({done: true, error: {message: 'quota'}})
                : json(service('run.googleapis.com', 'DISABLED'))) as unknown as typeof fetch

        await expect(adapter().create({values: {service: 'run.googleapis.com'}})).rejects.toThrow(/quota/)
    })

    test('deleting is not offered', async () => {
        await expect(adapter().delete()).rejects.toBeInstanceOf(NotSupportedError)
    })
})

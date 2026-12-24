import {afterEach, describe, expect, test} from 'bun:test'
import {GcpResourceManagerAdapter} from './GcpResourceManagerAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {ConflictError, NotFoundError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4588'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): GcpResourceManagerAdapter {
    return new GcpResourceManagerAdapter(new GcpRestRuntimeClient(ENDPOINT, 'floci-local', 'us-central1'))
}

function stubFetch(handler: (url: URL, init?: RequestInit) => Response) {
    const calls: Array<{url: URL; init?: RequestInit}> = []
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const parsed = new URL(String(url))
        calls.push({url: parsed, init})
        return handler(parsed, init)
    }) as unknown as typeof fetch
    return calls
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status})

/** Shapes captured from floci/floci-gcp. */
function project(id: string, extra: Record<string, unknown> = {}) {
    return {
        projectNumber: '844615206834',
        projectId: id,
        lifecycleState: 'ACTIVE',
        name: id,
        createTime: '2026-12-24T01:38:03.022268715Z',
        ...extra,
    }
}

function operation(body: Record<string, unknown>) {
    return {
        name: 'operations/cp.844615206834',
        done: true,
        response: {'@type': 'type.googleapis.com/google.cloudresourcemanager.v1.Project', ...body},
    }
}

describe('GcpResourceManagerAdapter', () => {
    test('identifies itself as the GCP organizations adapter', () => {
        const instance = adapter()
        expect(instance.cloud).toBe('gcp')
        expect(instance.service).toBe('organizations')
        expect(instance.schema().displayName).toBe('Projects')
    })

    test('lists projects with state, parent, labels and number', async () => {
        stubFetch(() => json({
            projects: [
                project('demo-proj-689', {
                    name: 'Demo 689',
                    labels: {env: 'dev'},
                    parent: {type: 'organization', id: '123456'},
                }),
                project('old-proj-689', {lifecycleState: 'DELETE_REQUESTED'}),
            ],
        }))
        const [demo, old] = await adapter().list()

        expect(demo).toMatchObject({id: 'demo-proj-689', name: 'Demo 689', type: 'project', status: 'ACTIVE', service: 'organizations'})
        expect(demo?.metadata).toMatchObject({projectNumber: '844615206834', parent: 'organization/123456', labels: ['env=dev']})
        expect(demo?.unavailableActions).toBeUndefined()
        expect(old?.status).toBe('DELETE_REQUESTED')
        expect(old?.unavailableActions?.delete).toContain('Recover')
    })

    test('lists nothing as an empty array', async () => {
        stubFetch(() => json({}))
        expect(await adapter().list()).toEqual([])
    })

    test('follows the next page token and refuses a loop', async () => {
        const calls = stubFetch((url) => url.searchParams.get('pageToken') === 'MQ=='
            ? json({projects: [project('second-proj')]})
            : json({projects: [project('first-proj')], nextPageToken: 'MQ=='}))
        const resources = await adapter().list()
        expect(resources.map((resource) => resource.id)).toEqual(['first-proj', 'second-proj'])
        expect(calls).toHaveLength(2)

        stubFetch(() => json({projects: [project('loop-proj')], nextPageToken: 'same'}))
        await expect(adapter().list()).rejects.toThrow('pagination loop')
    })

    test('passes the state filter to the runtime and rejects an unknown state', async () => {
        const calls = stubFetch(() => json({projects: []}))
        await adapter().list({filters: {state: 'DELETE_REQUESTED'}})
        expect(calls[0]?.url.searchParams.get('filter')).toBe('lifecycleState:DELETE_REQUESTED')

        await expect(adapter().list({filters: {state: 'GONE'}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('searches name, id and number', async () => {
        stubFetch(() => json({projects: [project('alpha-proj', {name: 'Billing'}), project('beta-proj', {projectNumber: '999'})]}))
        expect((await adapter().list({search: 'bill'})).map((resource) => resource.id)).toEqual(['alpha-proj'])
        expect((await adapter().list({search: '999'})).map((resource) => resource.id)).toEqual(['beta-proj'])
    })

    test('marks the default project as not deletable', async () => {
        stubFetch(() => json({projects: [project('floci-local')]}))
        const [resource] = await adapter().list()
        expect(resource?.unavailableActions?.delete).toContain('default project')
    })

    test('inspects through the list filter and never GETs the project by id', async () => {
        const calls = stubFetch((url) => json({projects: [project('demo-proj-689', {labels: {env: 'dev'}, parent: {type: 'folder', id: '77'}})]}))
        const resource = await adapter().get('demo-proj-689')

        expect(resource?.metadata).toMatchObject({parent: 'folder/77', labels: ['env=dev']})
        expect(calls).toHaveLength(1)
        expect(calls[0]?.url.pathname).toBe('/v1/projects')
        expect(calls[0]?.url.searchParams.get('filter')).toBe('id:demo-proj-689')
    })

    test('reports an unknown project as missing without registering it', async () => {
        const calls = stubFetch(() => json({projects: [project('other-proj')]}))
        expect(await adapter().get('never-seen')).toBeNull()
        expect(calls.every((call) => call.init?.method === undefined || call.init.method === 'GET')).toBe(true)
        expect(calls.every((call) => call.url.pathname === '/v1/projects')).toBe(true)

        const untouched = stubFetch(() => json({projects: []}))
        expect(await adapter().get('../etc')).toBeNull()
        expect(untouched).toHaveLength(0)
    })

    test('creates a project and reads the project from the operation', async () => {
        const calls = stubFetch(() => json(operation(project('demo-proj-689', {
            name: 'Demo 689',
            labels: {env: 'dev', team: 'platform'},
            parent: {type: 'organization', id: '123456'},
        }))))
        const resource = await adapter().create({values: {
            projectId: 'demo-proj-689',
            name: 'Demo 689',
            labels: 'env=dev\nteam = platform\n',
            parentType: 'organization',
            parentId: '123456',
        }})

        expect(resource).toMatchObject({id: 'demo-proj-689', name: 'Demo 689', status: 'ACTIVE'})
        const request = calls.find((call) => call.init?.method === 'POST')
        expect(request?.url.pathname).toBe('/v1/projects')
        expect(request?.init?.method).toBe('POST')
        expect(JSON.parse(String(request?.init?.body))).toEqual({
            projectId: 'demo-proj-689',
            name: 'Demo 689',
            labels: {env: 'dev', team: 'platform'},
            parent: {type: 'organization', id: '123456'},
        })
    })

    test('accepts label keys that Object.prototype also has', async () => {
        const calls = stubFetch((url, init) => init?.method === 'POST'
            ? json(operation(project('proto-proj-1')))
            : json({projects: []}))
        await adapter().create({values: {projectId: 'proto-proj-1', labels: 'constructor=foo\ntostring=bar'}})
        const post = calls.find((call) => call.init?.method === 'POST')
        expect(JSON.parse(String(post?.init?.body)).labels).toEqual({constructor: 'foo', tostring: 'bar'})
    })

    test('refuses an id the runtime already lists, such as the default project, without posting', async () => {
        const calls = stubFetch(() => json({projects: [project('floci-local')]}))
        await expect(adapter().create({values: {projectId: 'floci-local', name: 'Replaced'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.init?.method === 'POST')).toBe(false)
    })

    test('creates with only a project id', async () => {
        const calls = stubFetch(() => json(operation(project('minimal-proj'))))
        await adapter().create({values: {projectId: 'minimal-proj', parentType: 'none', parentId: ''}})
        const post = calls.find((call) => call.init?.method === 'POST')
        expect(JSON.parse(String(post?.init?.body))).toEqual({projectId: 'minimal-proj'})
    })

    test('refuses a project id that is taken instead of updating it', async () => {
        const calls = stubFetch((url, init) => init?.method === 'POST'
            ? json({error: {code: 409, message: 'Requested entity already exists', status: 'ALREADY_EXISTS'}}, 409)
            : json({projects: []}))
        await expect(adapter().create({values: {projectId: 'demo-proj-689'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.map((call) => call.init?.method ?? 'GET')).toEqual(['GET', 'POST'])
    })

    test('validates the id, name, labels and parent before calling the runtime', async () => {
        const calls = stubFetch(() => json({}))
        const create = (values: Record<string, unknown>) => adapter().create({values})

        await expect(create({})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'BAD'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'short'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'ends-with-hyphen-'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', name: 'ab'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', labels: 'Env=dev'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', labels: 'env=dev\nenv=prod'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', parentType: 'folder'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', parentType: 'folder', parentId: 'abc'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({projectId: 'good-proj-1', parentType: 'team', parentId: '1'})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('deletes an existing project', async () => {
        const calls = stubFetch((url, init) => init?.method === 'DELETE' ? json({}) : json({projects: [project('demo-proj-689')]}))
        await adapter().delete('demo-proj-689')

        const request = calls.find((call) => call.init?.method === 'DELETE')
        expect(request?.url.pathname).toBe('/v1/projects/demo-proj-689')
    })

    test('refuses to delete an unknown project instead of registering it', async () => {
        const calls = stubFetch(() => json({projects: []}))
        await expect(adapter().delete('never-seen')).rejects.toBeInstanceOf(NotFoundError)
        expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(false)
    })

    test('refuses to delete the default project', async () => {
        const calls = stubFetch(() => json({projects: [project('floci-local')]}))
        await expect(adapter().delete('floci-local')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('recovers a project pending deletion with a JSON undelete', async () => {
        let recovered = false
        const calls = stubFetch((url, init) => {
            if (init?.method === 'POST') {
                recovered = true
                return json({})
            }
            return json({projects: [project('demo-proj-689', {lifecycleState: recovered ? 'ACTIVE' : 'DELETE_REQUESTED'})]})
        })
        const resource = await adapter().recover('demo-proj-689')

        const request = calls.find((call) => call.init?.method === 'POST')
        expect(request?.url.pathname).toBe('/v1/projects/demo-proj-689:undelete')
        expect(new Headers(request?.init?.headers).get('content-type')).toBe('application/json')
        expect(request?.init?.body).toBe('{}')
        expect(resource.status).toBe('ACTIVE')
    })

    test('refuses to recover a project that is not pending deletion or does not exist', async () => {
        const calls = stubFetch(() => json({projects: [project('demo-proj-689')]}))
        await expect(adapter().recover('demo-proj-689')).rejects.toBeInstanceOf(ConflictError)
        await expect(adapter().recover('never-seen')).rejects.toBeInstanceOf(NotFoundError)
        expect(calls.some((call) => call.init?.method === 'POST')).toBe(false)
    })
})

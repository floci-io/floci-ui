import {afterEach, describe, expect, test} from 'bun:test'
import {GcpMonitoringAdapter} from './GcpMonitoringAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {ValidationError} from '../cloud-spi/errors'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function setup(reply: (path: string, init: RequestInit) => Response, project = 'project') {
    const calls: {path: string; init: RequestInit}[] = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const path = String(url).replace('http://runtime', '')
        calls.push({path, init}); return reply(path, init)
    }) as typeof fetch
    return {adapter: new GcpMonitoringAdapter(new GcpRestRuntimeClient('http://runtime', project, 'region')), calls}
}
describe('Monitoring configurations', () => {
    for (const kind of ['alertPolicies', 'notificationChannels', 'uptimeCheckConfigs']) {
        test(`lists, inspects, creates and deletes ${kind}`, async () => {
            const name = `projects/project/${kind}/id`
            const body = {name, displayName: 'test', conditions: [{displayName: 'condition'}], notificationChannels: ['channel'], monitoredResource: {type: 'uptime_url'}, period: '60s'}
            const {adapter, calls} = setup((path, init) => Response.json(path.includes(`/${kind}?`) ? {[kind]: [body]} : init.method === 'DELETE' ? {} : body))
            expect(await adapter.list({filters: {kind}})).toHaveLength(1)
            expect(await adapter.list({filters: {kind}, search: 'absent'})).toHaveLength(0)
            expect((await adapter.get(name))?.metadata.period).toBe('60s')
            expect((await adapter.create({values: {kind, configuration: JSON.stringify(body)}})).id).toBe(name)
            expect(JSON.parse(String(calls.at(-1)?.init.body))).toEqual(body)
            await adapter.delete(name)
            expect(calls.at(-1)?.init.method).toBe('DELETE')
        })
        test(`empty ${kind} is an empty list`, async () => {
            const {adapter} = setup(() => Response.json({}))
            expect(await adapter.list({filters: {kind}})).toEqual([])
        })
    }
    test('all resource kinds coexist with metric descriptors', async () => {
        const {adapter} = setup(path => Response.json(path.includes('metricDescriptors') ? {metricDescriptors: [{type: 'custom.googleapis.com/test'}]} : path.includes('alertPolicies') ? {alertPolicies: [{name: 'projects/project/alertPolicies/1', displayName: 'policy'}]} : {}))
        expect((await adapter.list()).map(row => row.type)).toEqual(['metric-descriptor', 'alert-policy'])
    })
    test('pages configurations and rejects endless cursors', async () => {
        let requests = 0
        const {adapter} = setup(() => { requests++; return Response.json({nextPageToken: 'loop'}) })
        await expect(adapter.list({filters: {kind: 'alertPolicies'}})).rejects.toThrow('pagination')
        expect(requests).toBe(100)
    })
    test('keeps notification credentials out of resources', async () => {
        const {adapter} = setup(() => Response.json({name: 'projects/project/notificationChannels/1', labels: {auth_token: 'secret'}, sensitiveLabels: {authToken: 'secret'}}))
        const resource = await adapter.get('projects/project/notificationChannels/1')
        expect(JSON.stringify(resource)).not.toContain('secret')
        expect(resource?.metadata.labels).toEqual({})
    })
    test('rejects malformed JSON and foreign project ids', async () => {
        const {adapter, calls} = setup(() => Response.json({}))
        await expect(adapter.create({values: {kind: 'alertPolicies', configuration: '{'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.get('projects/other/alertPolicies/1')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
    test('runtime validation errors survive and missing resources are null', async () => {
        const {adapter} = setup((_path, init) => Response.json({error: {message: 'Invalid conditions'}}, {status: init.method === 'POST' ? 400 : 404}))
        await expect(adapter.create({values: {kind: 'alertPolicies', configuration: '{}'}})).rejects.toThrow('Invalid conditions')
        expect(await adapter.get('projects/project/alertPolicies/missing')).toBeNull()
    })
})

test('accepts the configured project number and canonical ID but rejects a different project', async () => {
    const canonical = 'projects/canonical-project/notificationChannels/channel'
    const {adapter, calls} = setup((path, init) => {
        if (path === '/v1/projects/123456789') return Response.json({projectId: 'canonical-project', projectNumber: '123456789'})
        if (init.method === 'DELETE') return Response.json({})
        return Response.json({name: canonical, displayName: 'channel'})
    }, '123456789')
    const created = await adapter.create({values: {kind: 'notificationChannels', configuration: {type: 'email'}}})
    expect((await adapter.get(created.id))?.id).toBe(canonical)
    await adapter.delete(created.id)
    expect(calls.some(call => call.init.method === 'DELETE' && call.path === '/v3/' + canonical)).toBe(true)
    await expect(adapter.delete('projects/other-project/notificationChannels/channel')).rejects.toBeInstanceOf(ValidationError)
    expect(calls.filter(call => call.init.method === 'DELETE')).toHaveLength(1)
})

test('preserves non-secret channel labels and redacts uptime credentials on all reads', async () => {
    const channel = {name: 'projects/project/notificationChannels/email', labels: {email_address: 'test@example.test', auth_token: 'channel-secret', password: 'channel-secret'}, sensitiveLabels: {password: 'channel-secret'}}
    const uptime = {name: 'projects/project/uptimeCheckConfigs/site', httpCheck: {path: '/status', authInfo: {username: 'user', password: 'uptime-secret'}, headers: {aUtHoRiZaTiOn: 'uptime-secret', Cookie: 'uptime-secret', 'X-Trace': 'trace-id'}}}
    const {adapter} = setup(path => Response.json(path.includes('/notificationChannels') ? channel : path.includes('uptimeCheckConfigs?') ? {uptimeCheckConfigs: [uptime]} : uptime))
    expect((await adapter.get(channel.name))?.metadata.labels).toEqual({email_address: 'test@example.test'})
    const inspected = await adapter.get(uptime.name)
    const listed = await adapter.list({filters: {kind: 'uptimeCheckConfigs'}})
    const created = await adapter.create({values: {kind: 'uptimeCheckConfigs', configuration: uptime}})
    for (const resource of [inspected, ...listed, created]) {
        expect(JSON.stringify(resource)).not.toContain('uptime-secret')
        expect(resource?.metadata.httpCheck).toEqual({path: '/status', headers: {'X-Trace': 'trace-id'}})
    }
})

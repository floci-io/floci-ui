import {afterEach, describe, expect, test} from 'bun:test'
import {GcpMonitoringAdapter} from './GcpMonitoringAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {AccessDeniedError, NotImplementedByRuntimeError, RateLimitedError, RuntimeError, RuntimeUnavailableError, ValidationError} from '../cloud-spi/errors'
import {CloudProxyService} from '../service/CloudProxyService'
import {CloudAdapterRegistry} from '../registry/CloudAdapterRegistry'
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
    test('default list holds metric descriptors and every configuration kind', async () => {
        const {adapter} = setup(path => Response.json(path.includes('metricDescriptors') ? {metricDescriptors: [{type: 'custom.googleapis.com/test'}]}
            : path.includes('alertPolicies') ? {alertPolicies: [{name: 'projects/project/alertPolicies/1', displayName: 'policy'}]}
            : path.includes('notificationChannels') ? {notificationChannels: [{name: 'projects/project/notificationChannels/1', displayName: 'channel', type: 'email'}]}
            : {uptimeCheckConfigs: [{name: 'projects/project/uptimeCheckConfigs/1', displayName: 'uptime'}]}))
        expect((await adapter.list()).map(row => row.type)).toEqual(['metric-descriptor', 'alert-policy', 'notification-channel', 'uptime-check'])
        expect((await adapter.list({search: 'policy'})).map(row => row.type)).toEqual(['alert-policy'])
    })
    test('an explicit metric filter does not query configuration collections', async () => {
        const {adapter, calls} = setup(() => Response.json({metricDescriptors: [{type: 'custom.googleapis.com/test'}]}))
        expect((await adapter.list({filters: {kind: 'metricDescriptors'}}))).toHaveLength(1)
        expect(calls).toHaveLength(1)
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
    const uptime = {name: 'projects/project/uptimeCheckConfigs/site', httpCheck: {path: '/status', authInfo: {username: 'user', password: 'uptime-secret'}, headers: {aUtHoRiZaTiOn: 'uptime-secret', Cookie: 'uptime-secret', 'X-Goog-Api-Key': 'uptime-secret', 'X-Auth-Token': 'uptime-secret', 'X-Trace': 'trace-id'}}}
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

describe('Monitoring review regressions', () => {
    test('older runtimes retain default metrics and service availability', async () => {
        const {adapter, calls} = setup(path => path.includes('metricDescriptors')
            ? Response.json({metricDescriptors: [{type: 'custom.googleapis.com/legacy'}]})
            : Response.json({error: {message: 'Not found'}}, {status: 404}))
        expect((await adapter.list()).map(row => row.id)).toEqual(['custom.googleapis.com/legacy'])
        const service = new CloudProxyService(new CloudAdapterRegistry([adapter]))
        expect((await service.serviceStatus('gcp', 'cloudwatch')).runtime).toBe('reachable')
        expect(calls).toHaveLength(5)
        expect(calls.at(-1)?.path).toBe('/v3/projects/project/metricDescriptors?pageSize=1')
        expect(adapter.schema().filters?.find(field => field.name === 'kind')?.defaultValue).toBeUndefined()
    })

    for (const kind of ['alertPolicies', 'notificationChannels', 'uptimeCheckConfigs']) {
        for (const status of [404, 501]) {
            test(`${kind} reports an actionable unsupported error for HTTP${status}`, async () => {
                const {adapter} = setup(() => Response.json({error: {message: 'Not supported'}}, {status}))
                await expect(adapter.list({filters: {kind}})).rejects.toBeInstanceOf(NotImplementedByRuntimeError)
                await expect(adapter.list({filters: {kind}})).rejects.toThrow('Floci-GCP 0.14.0 or newer')
                await expect(adapter.create({values: {kind, configuration: {}}})).rejects.toBeInstanceOf(NotImplementedByRuntimeError)
            })
        }
    }

    test('preserves auth, throttling, server and transport failures', async () => {
        for (const [status, Failure] of [[403, AccessDeniedError], [429, RateLimitedError], [500, RuntimeError], [503, RuntimeUnavailableError]] as const) {
            const {adapter} = setup(() => Response.json({error: {message: 'upstream failure'}}, {status}))
            await expect(adapter.list({filters: {kind: 'alertPolicies'}})).rejects.toBeInstanceOf(Failure)
            await expect(adapter.create({values: {kind: 'alertPolicies', configuration: {}}})).rejects.toBeInstanceOf(Failure)
            await expect(adapter.health()).rejects.toBeInstanceOf(Failure)
        }
        const {adapter} = setup(() => { throw new TypeError('connection refused') })
        await expect(adapter.list({filters: {kind: 'notificationChannels'}})).rejects.toBeInstanceOf(RuntimeUnavailableError)
    })

    test('redacts PagerDuty service keys on create, list and inspect, without mutating requests', async () => {
        const record = {name: 'projects/project/notificationChannels/pagerduty', type: 'pagerduty', labels: {service_key: 'pagerduty-secret', serviceKey: 'pagerduty-secret', email_address: 'test@example.test'}, sensitiveLabels: {serviceKey: 'pagerduty-secret'}}
        const {adapter, calls} = setup(path => Response.json(path.includes('notificationChannels?') ? {notificationChannels: [record]} : record))
        const created = await adapter.create({values: {kind: 'notificationChannels', configuration: record}})
        expect(JSON.parse(String(calls[0].init.body)).labels.service_key).toBe('pagerduty-secret')
        for (const resource of [created, await adapter.get(record.name), ...await adapter.list({filters: {kind: 'notificationChannels'}})]) {
            expect(JSON.stringify(resource)).not.toContain('pagerduty-secret')
            expect(resource?.metadata.labels).toEqual({email_address: 'test@example.test'})
        }
        expect(record.labels.service_key).toBe('pagerduty-secret')
    })
})

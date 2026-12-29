import {afterEach, describe, expect, test} from 'bun:test'
import {OciMonitoringAdapter} from './OciMonitoringAdapter'
import {OciRestRuntimeClient} from '../oci'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const topic = 'ocid1.onstopic.oc1.iad.alerts'
const alarmId = 'ocid1.alarm.oc1.iad.high'

const alarm = {
    id: alarmId,
    displayName: 'high-latency',
    compartmentId: compartment,
    metricCompartmentId: compartment,
    namespace: 'my_app',
    query: 'latency[1m].max() > 100',
    severity: 'CRITICAL',
    destinations: [topic],
    isEnabled: true,
    lifecycleState: 'ACTIVE',
    resolution: '1m',
    pendingDuration: 'PT1M',
    timeCreated: '2026-12-29T14:13:31.725Z',
}
const status = {id: alarmId, status: 'FIRING', severity: 'CRITICAL', timestampTriggered: '2026-12-29T14:20:00Z', alarmSummary: 'Alarm "high-latency" is in a "FIRING" state.'}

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
    return {calls, adapter: new OciMonitoringAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

/** Answers the alarm, status and metric reads the way the runtime does. */
function runtime(overrides: {alarms?: unknown[]; statuses?: unknown[]; metrics?: unknown[]; streams?: unknown[]} = {}) {
    return (path: string): Response => {
        if (path.startsWith('/20180401/alarms/status')) return Response.json(overrides.statuses ?? [status])
        if (path.startsWith('/20180401/alarms?')) return Response.json(overrides.alarms ?? [alarm])
        if (path.includes('/metrics/actions/listMetrics')) return Response.json(overrides.metrics ?? [{name: 'latency', namespace: 'my_app'}])
        if (path.includes('/metrics/actions/summarizeMetricsData')) return Response.json(overrides.streams ?? [])
        return Response.json({})
    }
}

describe('OCI Monitoring list', () => {
    test('lists alarms with their state and severity, then the metrics', async () => {
        const {adapter, calls} = setup(runtime())
        const rows = await adapter.list()

        expect(rows.map((row) => [row.type, row.name])).toEqual([['alarm', 'high-latency'], ['metric', 'my_app/latency']])
        expect(rows[0]).toMatchObject({id: alarmId, status: 'FIRING', region: 'us-ashburn-1'})
        expect(rows[0].metadata).toMatchObject({severity: 'CRITICAL', query: 'latency[1m].max() > 100', namespace: 'my_app', destinations: [topic], isEnabled: true})
        expect(rows[1].id).toBe('my_app/latency')
        expect(calls.some((call) => call.path.startsWith(`/20180401/alarms?compartmentId=${encodeURIComponent(compartment)}`))).toBe(true)
        const list = calls.find((call) => call.path.includes('listMetrics'))!
        expect(list.init.method).toBe('POST')
        expect(JSON.parse(String(list.init.body))).toEqual({groupBy: ['namespace', 'name', 'resourceGroup']})
    })

    test('an empty runtime lists nothing', async () => {
        const {adapter} = setup(runtime({alarms: [], statuses: [], metrics: []}))
        expect(await adapter.list()).toEqual([])
    })

    test('the kind filter reads only alarms or only metrics', async () => {
        const alarmsOnly = setup(runtime())
        expect((await alarmsOnly.adapter.list({filters: {kind: 'alarm'}})).map((row) => row.type)).toEqual(['alarm'])
        expect(alarmsOnly.calls.some((call) => call.path.includes('listMetrics'))).toBe(false)

        const metricsOnly = setup(runtime())
        expect((await metricsOnly.adapter.list({filters: {kind: 'metric'}})).map((row) => row.type)).toEqual(['metric'])
        expect(metricsOnly.calls.some((call) => call.path.startsWith('/20180401/alarms?'))).toBe(false)

        await expect(setup(runtime()).adapter.list({filters: {kind: 'other'}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('searches by name and hides deleted alarms', async () => {
        const gone = {...alarm, id: 'ocid1.alarm.oc1.iad.gone', displayName: 'gone', lifecycleState: 'DELETED'}
        const {adapter} = setup(runtime({alarms: [alarm, gone]}))

        expect((await adapter.list()).map((row) => row.name)).toEqual(['high-latency', 'my_app/latency'])
        expect((await adapter.list({search: 'HIGH'})).map((row) => row.name)).toEqual(['high-latency'])
    })

    test('a metric in a resource group has its own row and id', async () => {
        const {adapter} = setup(runtime({alarms: [], metrics: [{name: 'latency', namespace: 'my_app', resourceGroup: 'rg1'}, {name: 'latency', namespace: 'my_app'}]}))
        const rows = await adapter.list()
        expect(rows.map((row) => row.id)).toEqual(['my_app/latency/rg1', 'my_app/latency'])
        expect(new Set(rows.map((row) => row.name)).size).toBe(2)
    })

    test('follows opc-next-page for alarms', async () => {
        const second = {...alarm, id: 'ocid1.alarm.oc1.iad.second', displayName: 'second'}
        const {adapter} = setup((path) => {
            if (path.startsWith('/20180401/alarms?')) {
                return path.includes('page=p2')
                    ? Response.json([second])
                    : Response.json([alarm], {headers: {'opc-next-page': 'p2'}})
            }
            return runtime({metrics: []})(path)
        })
        expect((await adapter.list({filters: {kind: 'alarm'}})).map((row) => row.name)).toEqual(['high-latency', 'second'])
    })
})

describe('OCI Monitoring inspect', () => {
    test('an alarm carries its state, history and suppressions', async () => {
        const entry = {summary: 'OK to FIRING', timestamp: '2026-12-29T14:20:00Z'}
        const {adapter, calls} = setup((path) => {
            if (path.startsWith(`/20180401/alarms/${alarmId}/history`)) return Response.json({alarmId, entries: [entry]})
            if (path.startsWith('/20180401/alarmSuppressions')) return Response.json({items: [{id: 'ocid1.alarmsuppression.oc1.iad.s1', level: 'ALARM'}]})
            if (path === `/20180401/alarms/${alarmId}`) return Response.json(alarm)
            return runtime()(path)
        })
        const resource = await adapter.get(alarmId)

        expect(resource).toMatchObject({id: alarmId, type: 'alarm', status: 'FIRING'})
        expect(resource?.metadata.history).toEqual([entry])
        expect(resource?.metadata.suppressions).toEqual([{id: 'ocid1.alarmsuppression.oc1.iad.s1', level: 'ALARM'}])
        expect(resource?.metadata.summary).toContain('FIRING')
        expect(calls.some((call) => call.path.includes(`alarmId=${alarmId}`))).toBe(true)
    })

    test('reads every page of an alarm history and its suppressions', async () => {
        const entry = (n: number) => ({summary: `change ${n}`, timestamp: `2026-12-29T14:2${n}:00Z`})
        const sup = (n: number) => ({id: `ocid1.alarmsuppression.oc1.iad.s${n}`})
        const {adapter, calls} = setup((path) => {
            if (path.startsWith(`/20180401/alarms/${alarmId}/history`)) {
                return path.includes('page=h2')
                    ? Response.json({entries: [entry(2)]})
                    : Response.json({entries: [entry(1)]}, {headers: {'opc-next-page': 'h2'}})
            }
            if (path.startsWith('/20180401/alarmSuppressions')) {
                return path.includes('page=s2')
                    ? Response.json({items: [sup(2)]})
                    : Response.json({items: [sup(1)]}, {headers: {'opc-next-page': 's2'}})
            }
            if (path === `/20180401/alarms/${alarmId}`) return Response.json(alarm)
            return runtime()(path)
        })
        const resource = await adapter.get(alarmId)

        expect(resource?.metadata.history).toEqual([entry(1), entry(2)])
        expect(resource?.metadata.suppressions).toEqual([sup(1), sup(2)])
        expect(calls.filter((call) => call.path.includes('/history'))).toHaveLength(2)
    })

    test('an alarm with no status yet reads as its lifecycle state', async () => {
        const {adapter} = setup((path) => path === `/20180401/alarms/${alarmId}` ? Response.json(alarm) : runtime({statuses: []})(path))
        expect((await adapter.get(alarmId))?.status).toBe('ACTIVE')
    })

    test('a missing or deleted alarm is null', async () => {
        expect(await setup(() => new Response('{}', {status: 404})).adapter.get(alarmId)).toBeNull()
        expect(await setup(() => Response.json({...alarm, lifecycleState: 'DELETED'})).adapter.get(alarmId)).toBeNull()
    })

    test('a metric reads its series over an explicit range, newest point first', async () => {
        const points = Array.from({length: 25}, (_, index) => ({timestamp: `2026-12-29T14:${String(index).padStart(2, '0')}:00Z`, value: index}))
        const {adapter, calls} = setup(runtime({streams: [{name: 'latency', namespace: 'my_app', dimensions: {host: 'web-1'}, resolution: '1m', aggregatedDatapoints: points}]}))
        const resource = await adapter.get('my_app/latency')

        const summarize = calls.find((call) => call.path.includes('summarizeMetricsData'))!
        const body = JSON.parse(String(summarize.init.body))
        expect(body.namespace).toBe('my_app')
        expect(body.query).toBe('latency[1m].mean()')
        expect(Date.parse(body.endTime)).toBeGreaterThan(Date.now())
        expect(Date.parse(body.startTime)).toBeLessThan(Date.now() - 2 * 60 * 60 * 1000)
        const series = resource?.metadata.series as Array<{dimensions: unknown; datapoints: Array<{value: number}>}>
        expect(series).toHaveLength(1)
        expect(series[0].dimensions).toEqual({host: 'web-1'})
        expect(series[0].datapoints).toHaveLength(20)
        expect(series[0].datapoints[0].value).toBe(24)
        expect(resource?.unavailableActions?.delete).toBeDefined()
    })

    test('a metric whose name or resource group holds a dollar sign is inspectable', async () => {
        const {adapter, calls} = setup(runtime({metrics: [{name: 'cost$total', namespace: 'my_app', resourceGroup: 'rg$1'}]}))
        const resource = await adapter.get('my_app/cost$total/rg$1')

        expect(resource?.id).toBe('my_app/cost$total/rg$1')
        const summarize = calls.find((call) => call.path.includes('summarizeMetricsData'))!
        expect(JSON.parse(String(summarize.init.body))).toMatchObject({query: 'cost$total[1m].mean()', resourceGroup: 'rg$1'})
    })

    test('a metric the runtime does not know is null, and a bad id never reaches it', async () => {
        const {adapter, calls} = setup(runtime({metrics: []}))
        expect(await adapter.get('my_app/nothing')).toBeNull()
        calls.length = 0
        await expect(adapter.get('not a metric')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.get('my_app/a/b/c')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.get('9bad/latency')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})

describe('OCI Monitoring create and delete', () => {
    const values = {name: 'high-latency', namespace: 'my_app', query: 'latency[1m].max() > 100', severity: 'CRITICAL', destination: topic}

    test('creates an alarm that targets a Notifications topic', async () => {
        const {adapter, calls} = setup(() => Response.json(alarm))
        const created = await adapter.create({values})

        expect(created).toMatchObject({id: alarmId, type: 'alarm', name: 'high-latency'})
        expect(calls[0].path).toBe('/20180401/alarms')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({
            compartmentId: compartment,
            displayName: 'high-latency',
            metricCompartmentId: compartment,
            namespace: 'my_app',
            query: 'latency[1m].max() > 100',
            severity: 'CRITICAL',
            destinations: [topic],
            isEnabled: true,
        })
    })

    test('sends the pending duration when given', async () => {
        const {adapter, calls} = setup(() => Response.json(alarm))
        await adapter.create({values: {...values, pendingDuration: 'PT5M'}})
        expect(JSON.parse(String(calls[0].init.body)).pendingDuration).toBe('PT5M')
    })

    test('rejects bad input before calling the runtime', async () => {
        const {adapter, calls} = setup(() => Response.json(alarm))
        const bad: Array<Record<string, unknown>> = [
            {...values, name: ''},
            {...values, name: 'a'.repeat(256)},
            {...values, namespace: 'oci_x y'},
            {...values, query: ''},
            {...values, severity: 'LOUD'},
            {...values, destination: 'my-topic'},
            {...values, pendingDuration: 'PT2H'},
        ]
        for (const input of bad) await expect(adapter.create({values: input})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('a runtime rejection keeps its message', async () => {
        const {adapter} = setup(() => Response.json({code: 'InvalidParameter', message: 'An alarm query needs a condition, such as > 80, or absent()'}, {status: 400}))
        await expect(adapter.create({values: {...values, query: 'latency[1m].max()'}})).rejects.toThrow('needs a condition')
    })

    test('deletes an alarm by OCID and never a metric', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204}))
        await adapter.delete(alarmId)

        expect(calls[0].path).toBe(`/20180401/alarms/${alarmId}`)
        expect(calls[0].init.method).toBe('DELETE')
        await expect(adapter.delete('my_app/latency')).rejects.toBeInstanceOf(NotSupportedError)
        expect(calls).toHaveLength(1)
    })

    test('health lists one alarm', async () => {
        const {adapter, calls} = setup(() => Response.json([]))
        await adapter.health()
        expect(calls[0].path).toContain('limit=1')
    })
})

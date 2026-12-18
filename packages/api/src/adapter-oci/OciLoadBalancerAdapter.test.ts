import {afterEach, describe, expect, test} from 'bun:test'
import {OciLoadBalancerAdapter} from './OciLoadBalancerAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const subnetId = 'ocid1.subnet.oc1.iad.web'
const balancer = {
    id: 'ocid1.loadbalancer.oc1.iad.web',
    displayName: 'web',
    compartmentId: compartment,
    lifecycleState: 'ACTIVE',
    shapeName: 'flexible',
    shapeDetails: {minimumBandwidthInMbps: 10, maximumBandwidthInMbps: 100},
    ipAddresses: [{ipAddress: '127.0.0.1', isPublic: true}],
    isPrivate: false,
    subnetIds: [subnetId],
    timeCreated: '2026-12-16T21:12:02.450Z',
    listeners: {http: {name: 'http', defaultBackendSetName: 'web', port: 80, protocol: 'HTTP'}},
    backendSets: {
        web: {
            name: 'web',
            policy: 'ROUND_ROBIN',
            backends: [
                {name: '10.0.0.10:8080', ipAddress: '10.0.0.10', port: 8080, weight: 1},
                {name: '10.0.0.11:8080', ipAddress: '10.0.0.11', port: 8080, weight: 1},
            ],
            healthChecker: {protocol: 'HTTP', urlPath: '/health'},
        },
    },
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
    return {calls, adapter: new OciLoadBalancerAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

describe('OCI Load Balancer', () => {
    test('lists load balancers with shape, IP and state, leaving out deleted ones', async () => {
        const {adapter, calls} = setup(() => Response.json([balancer, {...balancer, id: 'ocid1.loadbalancer.oc1.iad.old', displayName: 'old', lifecycleState: 'DELETED'}]))

        const rows = await adapter.list()

        expect(rows.map((row) => [row.name, row.status, row.metadata.shapeName, row.metadata.ipAddress, row.metadata.visibility])).toEqual([
            ['web', 'ACTIVE', 'flexible', '127.0.0.1', 'public'],
        ])
        expect(calls[0].path).toBe(`/20170115/loadBalancers?compartmentId=${encodeURIComponent(compartment)}`)
    })

    test('an empty compartment stays empty and search matches the name', async () => {
        expect(await setup(() => Response.json([])).adapter.list()).toEqual([])
        const {adapter} = setup(() => Response.json([balancer]))
        expect(await adapter.list({search: 'nope'})).toEqual([])
        expect((await adapter.list({search: 'WE'})).map((row) => row.name)).toEqual(['web'])
    })

    test('inspect shows backend sets, backends with health, and listeners', async () => {
        const {adapter, calls} = setup((path) => {
            if (path.endsWith('/backendSets/web/health')) {
                return Response.json({status: 'WARNING', criticalStateBackendNames: ['10.0.0.11:8080'], warningStateBackendNames: [], unknownStateBackendNames: []})
            }
            if (path.endsWith('/health')) return Response.json({status: 'WARNING'})
            return Response.json(balancer)
        })

        const resource = await adapter.get(balancer.id)

        expect(resource?.metadata.health).toBe('WARNING')
        expect(resource?.metadata.backendSets).toEqual([
            {
                name: 'web',
                policy: 'ROUND_ROBIN',
                health: 'WARNING',
                healthChecker: {protocol: 'HTTP', urlPath: '/health'},
                backends: [
                    {name: '10.0.0.10:8080', ipAddress: '10.0.0.10', port: 8080, weight: 1, health: 'OK', drain: false, backup: false, offline: false},
                    {name: '10.0.0.11:8080', ipAddress: '10.0.0.11', port: 8080, weight: 1, health: 'CRITICAL', drain: false, backup: false, offline: false},
                ],
            },
        ])
        expect(resource?.metadata.listeners).toEqual([{name: 'http', protocol: 'HTTP', port: 80, defaultBackendSetName: 'web'}])
        expect(calls.map((call) => call.path)).toContain(`/20170115/loadBalancers/${balancer.id}/backendSets/web/health`)
    })

    test('a missing or deleted load balancer is null, and a non LB id is refused', async () => {
        expect(await setup(() => Response.json({code: 'NotAuthorizedOrNotFound'}, {status: 404})).adapter.get(balancer.id)).toBeNull()
        const deleted = setup(() => Response.json({...balancer, lifecycleState: 'DELETED'}))
        expect(await deleted.adapter.get(balancer.id)).toBeNull()
        await expect(deleted.adapter.get('web')).rejects.toBeInstanceOf(ValidationError)
    })

    test('creates through the work request and reads the new load balancer back', async () => {
        const {adapter, calls} = setup((path, init) => {
            if (init.method === 'POST') return new Response(null, {status: 204, headers: {'opc-work-request-id': 'ocid1.coreservicesworkrequest.oc1..w'}})
            if (path.includes('/loadBalancerWorkRequests/')) return Response.json({loadBalancerId: balancer.id, lifecycleState: 'SUCCEEDED'})
            if (path.endsWith('/health')) return Response.json({status: 'UNKNOWN'})
            return Response.json({...balancer, listeners: {}, backendSets: {}})
        })

        const created = await adapter.create({values: {name: ' web ', subnetId, shapeName: 'flexible', maximumBandwidthInMbps: '200'}})

        expect(calls[0].path).toBe('/20170115/loadBalancers')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({
            compartmentId: compartment,
            displayName: 'web',
            shapeName: 'flexible',
            subnetIds: [subnetId],
            isPrivate: false,
            shapeDetails: {minimumBandwidthInMbps: 10, maximumBandwidthInMbps: 200},
        })
        expect(calls[1].path).toBe('/20170115/loadBalancerWorkRequests/ocid1.coreservicesworkrequest.oc1..w')
        expect(created).toMatchObject({id: balancer.id, status: 'ACTIVE'})
    })

    test('a fixed shape sends no shape details, and private is sent as isPrivate', async () => {
        const {adapter, calls} = setup((path, init) => {
            if (init.method === 'POST') return new Response(null, {status: 204, headers: {'opc-work-request-id': 'w'}})
            if (path.includes('/loadBalancerWorkRequests/')) return Response.json({loadBalancerId: balancer.id})
            if (path.endsWith('/health')) return Response.json({})
            return Response.json(balancer)
        })

        await adapter.create({values: {name: 'web', subnetId, shapeName: '100Mbps', visibility: 'private'}})

        const body = JSON.parse(String(calls[0].init.body))
        expect(body.shapeDetails).toBeUndefined()
        expect(body).toMatchObject({shapeName: '100Mbps', isPrivate: true})
    })

    test('a failed work request or a runtime refusal reaches the caller', async () => {
        const failed = setup((path, init) => {
            if (init.method === 'POST') return new Response(null, {status: 204, headers: {'opc-work-request-id': 'w'}})
            return Response.json({lifecycleState: 'FAILED', message: 'no capacity'})
        })
        await expect(failed.adapter.create({values: {name: 'web', subnetId}})).rejects.toThrow('FAILED')

        const refused = setup(() => Response.json({code: 'RelatedResourceNotAuthorizedOrNotFound', message: 'subnet ocid1.subnet.oc1..nope not found'}, {status: 400}))
        await expect(refused.adapter.create({values: {name: 'web', subnetId: 'ocid1.subnet.oc1..nope'}})).rejects.toThrow('subnet ocid1.subnet.oc1..nope not found')
    })

    test('rejects invalid input before a request', async () => {
        const {adapter, calls} = setup(() => Response.json({}))
        const invalid = [
            {subnetId},
            {name: 'a'.repeat(256), subnetId},
            {name: 'web'},
            {name: 'web', subnetId: 'ocid1.vcn.oc1..x'},
            {name: 'web', subnetId, shapeName: '1Gbps'},
            {name: 'web', subnetId, maximumBandwidthInMbps: '5'},
            {name: 'web', subnetId, maximumBandwidthInMbps: '9000'},
            {name: 'web', subnetId, visibility: 'internal'},
        ]
        for (const values of invalid) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('deletes by OCID', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204, headers: {'opc-work-request-id': 'w'}}))
        await adapter.delete(balancer.id)
        expect(calls[0]).toMatchObject({path: `/20170115/loadBalancers/${balancer.id}`, init: {method: 'DELETE'}})
        await expect(adapter.delete('web')).rejects.toBeInstanceOf(ValidationError)
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = setup(() => Response.json([])).adapter.schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual(schema.actions)
    })
})

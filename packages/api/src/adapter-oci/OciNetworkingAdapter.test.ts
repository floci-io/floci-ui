import {OciNetworkingAdapter} from './OciNetworkingAdapter'
import {afterEach, describe, expect, test} from 'bun:test'
import {OciRestRuntimeClient} from '../oci'
import {ValidationError} from '../cloud-spi/errors'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const compartment = 'ocid1.tenancy.oc1..test'
function setup(reply: (path: string, init: RequestInit) => Response) {
    const calls: {path: string; init: RequestInit}[] = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const path = String(url).replace('http://runtime', '')
        calls.push({path, init}); return reply(path, init)
    }) as unknown as typeof fetch
    return {calls, client: new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1')}
}

const vcn = {id: 'ocid1.vcn.oc1..network', displayName: 'network', lifecycleState: 'AVAILABLE', cidrBlocks: ['10.0.0.0/16']}
const subnet = {id: 'ocid1.subnet.oc1..subnet', displayName: 'subnet', vcnId: vcn.id, cidrBlock: '10.0.1.0/24', lifecycleState: 'AVAILABLE'}
describe('OCI networking', () => {
    test('VCNs and subnet child rows retain ids, CIDRs and states', async () => {
        const {client} = setup(path => Response.json(path.includes('/vcns?') ? [vcn] : [subnet])); const api = new OciNetworkingAdapter(client)
        expect((await api.list()).map(row => row.type)).toEqual(['vcn', 'subnet'])
        expect((await api.list({filters: {kind: 'vcns'}}))[0].metadata.cidrBlock).toBe('10.0.0.0/16')
        expect((await api.list({search: 'missing'}))).toEqual([])
    })
    test('empty compartments stay empty', async () => {
        const {client} = setup(() => Response.json([])); expect(await new OciNetworkingAdapter(client).list()).toEqual([])
    })
    test('VCN inspection reads child collections with both compartment and VCN scope', async () => {
        const {client, calls} = setup(path => Response.json(path.includes('?') ? [] : vcn))
        const resource = await new OciNetworkingAdapter(client).get(vcn.id)
        for (const key of ['subnets', 'internetGateways', 'natGateways', 'serviceGateways', 'routeTables', 'securityLists']) expect(resource?.metadata[key]).toEqual([])
        expect(calls.filter(call => call.path.includes('?')).every(call => call.path.includes('vcnId='+vcn.id) && call.path.includes('compartmentId='))).toBe(true)
    })
    test('creates a VCN and a subnet using the provider body', async () => {
        const {client, calls} = setup(path => Response.json(path.endsWith('/vcns') ? vcn : subnet));const api = new OciNetworkingAdapter(client)
        await api.create({values: {name: 'network', cidrBlock: '10.0.0.0/16'}})
        expect(JSON.parse(String(calls[0].init.body))).toMatchObject({cidrBlocks: ['10.0.0.0/16'], compartmentId: compartment})
        await api.create({values: {kind: 'subnets', name: 'subnet', cidrBlock: '10.0.1.0/24', vcnId: vcn.id}})
        expect(JSON.parse(String(calls[1].init.body))).toMatchObject({vcnId: vcn.id, cidrBlock: '10.0.1.0/24'})
        await api.delete(subnet.id); expect(calls.at(-1)?.init.method).toBe('DELETE')
    })
    test('runtime CIDR errors survive; missing resources return null', async () => {
        const {client} = setup((_path, init) => Response.json({code: 'InvalidParameter', message: 'Subnet is outside VCN CIDR'}, {status: init.method === 'POST' ? 400 : 404})); const api = new OciNetworkingAdapter(client)
        await expect(api.create({values: {kind: 'subnets', name: 'bad', cidrBlock: '192.168.0.0/24', vcnId: vcn.id}})).rejects.toThrow('Subnet is outside VCN CIDR')
        expect(await api.get(vcn.id)).toBeNull()
    })
    test('invalid kind and parent id fail before a request', async () => {
        const {client, calls} = setup(() => Response.json([]));const api = new OciNetworkingAdapter(client)
        await expect(api.create({values: {kind: 'subnets', name: 'bad', cidrBlock: '10.0.0.0/24', vcnId: 'unknown'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(api.list({filters: {kind: 'invalid'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})

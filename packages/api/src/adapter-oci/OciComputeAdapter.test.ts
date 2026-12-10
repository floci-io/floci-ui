import {OciComputeAdapter} from './OciComputeAdapter'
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

const instance = {id: 'ocid1.instance.oc1..vm', displayName: 'worker', compartmentId: compartment, lifecycleState: 'RUNNING', shape: 'VM.Standard.E4.Flex', sourceDetails: {imageId: 'ocid1.image.oc1..image'}}
describe('OCI Compute', () => {
    test('lists only active instances with shape and lifecycle state', async () => {
        const {client} = setup(() => Response.json([instance, {...instance, id: 'gone', lifecycleState: 'TERMINATED'}]))
        const api = new OciComputeAdapter(client)
        expect((await api.list())[0]).toMatchObject({id: instance.id, instanceClass: instance.shape, status: 'RUNNING'})
        expect(await api.list({search: 'missing'})).toEqual([])
    })
    test('empty compartment stays empty', async () => {
        const {client} = setup(() => Response.json([])); expect(await new OciComputeAdapter(client).list()).toEqual([])
    })
    test('inspect reads primary VNIC and excludes detached attachments', async () => {
        const {client, calls} = setup(path => Response.json(path.includes('/vnicAttachments?') ? [{vnicId: 'vnic', lifecycleState: 'ATTACHED'}, {vnicId: 'old', lifecycleState: 'DETACHED'}] : path.includes('/vnics/') ? {id: 'vnic', isPrimary: true, privateIp: '10.0.0.3', subnetId: 'subnet'} : instance))
        const resource = await new OciComputeAdapter(client).get(instance.id)
        expect(resource?.metadata.privateIp).toBe('10.0.0.3'); expect(resource?.metadata.imageId).toBe('ocid1.image.oc1..image')
        expect(calls.some(call => call.path.endsWith('/old'))).toBe(false)
    })
    test('launch maps the OCI body and discovers the availability domain', async () => {
        const {client, calls} = setup(path => Response.json(path.includes('/availabilityDomains?') ? [{name: 'AD-1'}] : instance))
        const resource = await new OciComputeAdapter(client).create({values: {name: 'worker', shape: instance.shape, imageId: 'ocid1.image.oc1..image', subnetId: 'ocid1.subnet.oc1..subnet'}})
        expect(resource.id).toBe(instance.id)
        expect(JSON.parse(String(calls.at(-1)?.init.body))).toMatchObject({compartmentId: compartment, availabilityDomain: 'AD-1', sourceDetails: {sourceType: 'image'}, createVnicDetails: {subnetId: 'ocid1.subnet.oc1..subnet', assignPublicIp: false}})
    })
    test('power actions use InstanceAction and delete terminates', async () => {
        const {client, calls} = setup(() => Response.json(instance)); const api = new OciComputeAdapter(client)
        await api.stop(instance.id); await api.start(instance.id); await api.reboot(instance.id); await api.stop(instance.id, true); await api.delete(instance.id)
        expect(calls.slice(0, 4).map(call => call.path.split('?')[1])).toEqual(['action=SOFTSTOP', 'action=START', 'action=SOFTRESET', 'action=STOP'])
        expect(calls.at(-1)?.init.method).toBe('DELETE')
    })
    test('missing and terminated instances are absent', async () => {
        const {client} = setup(() => Response.json({error: 'missing'}, {status: 404})); expect(await new OciComputeAdapter(client).get(instance.id)).toBeNull()
        const next = setup(() => Response.json({...instance, lifecycleState: 'TERMINATED'})); expect(await new OciComputeAdapter(next.client).get(instance.id)).toBeNull()
    })
    test('transitional states refuse power actions in the resource contract', async () => {
        const {client} = setup(() => Response.json([{...instance, lifecycleState: 'STARTING'}]))
        expect((await new OciComputeAdapter(client).list())[0].unavailableActions?.start).toBeTruthy()
    })
    test('old runtime health marks Compute unavailable, failures do not hide it', async () => {
        const {client} = setup(() => Response.json({status: 'UP', services: {networking: 'running'}}))
        expect((await new OciComputeAdapter(client).resolveDescriptorOverride()).availability).toBe('coming_soon')
        const next = setup(() => { throw new Error('offline') })
        expect(await new OciComputeAdapter(next.client).resolveDescriptorOverride()).toEqual({})
    })
    test('invalid input fails without writing and runtime errors survive', async () => {
        const {client, calls} = setup(() => Response.json({code: 'InvalidParameter', message: 'Unknown shape'}, {status: 400}))
        const api = new OciComputeAdapter(client)
        await expect(api.create({values: {}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
        await expect(api.create({values: {name: 'test', shape: 'unknown', imageId: 'ocid1.image.oc1..image', subnetId: 'ocid1.subnet.oc1..subnet', availabilityDomain: 'AD-1'}})).rejects.toThrow('Unknown shape')
    })
})

test('omits unspecified shape sizing and preserves explicit overrides', async () => {
    const {client, calls} = setup(() => Response.json(instance))
    const api = new OciComputeAdapter(client)
    const values = {name: 'worker', shape: 'VM.Standard2.1', imageId: 'ocid1.image.image', subnetId: 'ocid1.subnet.subnet', availabilityDomain: 'AD-1'}
    await api.create({values})
    expect(JSON.parse(String(calls.at(-1)?.init.body))).not.toHaveProperty('shapeConfig')
    await api.create({values: {...values, ocpus: '2', memoryInGBs: ''}})
    expect(JSON.parse(String(calls.at(-1)?.init.body)).shapeConfig).toEqual({ocpus: 2})
    expect(api.schema().fields.filter(field => ['ocpus', 'memoryInGBs'].includes(field.name)).every(field => field.defaultValue === undefined)).toBe(true)
})
test('keeps the region and availability domain distinct in list and schema', async () => {
    const {client} = setup(() => Response.json([{...instance, availabilityDomain: 'AD-1'}]))
    const api = new OciComputeAdapter(client)
    expect((await api.list())[0]).toMatchObject({region: 'us-ashburn-1', metadata: {availabilityDomain: 'AD-1'}})
    expect(api.schema().columns.find(column => column.label === 'Availability domain')?.path).toBe('metadata.availabilityDomain')
})

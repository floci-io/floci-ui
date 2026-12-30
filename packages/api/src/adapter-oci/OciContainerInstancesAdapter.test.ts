import {afterEach, describe, expect, test} from 'bun:test'
import {OciContainerInstancesAdapter} from './OciContainerInstancesAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ConflictError, NotFoundError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const subnet = 'ocid1.subnet.oc1.iad.sub'
const instanceId = 'ocid1.computecontainerinstance.oc1.iad.web'
const containerId = 'ocid1.computecontainer.oc1.iad.nginx'
const vnicId = 'ocid1.vnic.oc1.iad.v1'

const instance = {
    id: instanceId,
    displayName: 'web',
    compartmentId: compartment,
    availabilityDomain: 'Floc:US-ASHBURN-AD-1',
    faultDomain: 'FAULT-DOMAIN-1',
    lifecycleState: 'ACTIVE',
    containerCount: 1,
    volumeCount: 0,
    shape: 'CI.Standard.E4.Flex',
    shapeConfig: {ocpus: 1, memoryInGBs: 4},
    containerRestartPolicy: 'ALWAYS',
    timeCreated: '2026-12-29T14:19:33.390Z',
    containers: [{containerId, displayName: 'nginx'}],
    vnics: [{vnicId}],
}
const container = {
    id: containerId,
    displayName: 'nginx',
    containerInstanceId: instanceId,
    lifecycleState: 'ACTIVE',
    imageUrl: 'nginx:1.27-alpine',
    containerRestartAttemptCount: 0,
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
    return {calls, adapter: new OciContainerInstancesAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

const page = (items: unknown[]) => ({items})

describe('OCI Container Instances list', () => {
    test('lists instances with their state, shape and container count', async () => {
        const {adapter, calls} = setup(() => Response.json(page([instance])))
        const [row] = await adapter.list()

        expect(calls[0].path).toBe(`/20210415/containerInstances?compartmentId=${encodeURIComponent(compartment)}`)
        expect(row).toMatchObject({id: instanceId, name: 'web', type: 'instance', status: 'ACTIVE', instanceClass: 'CI.Standard.E4.Flex', region: 'us-ashburn-1'})
        expect(row.metadata).toMatchObject({containerCount: 1, availabilityDomain: 'Floc:US-ASHBURN-AD-1', containerRestartPolicy: 'ALWAYS'})
    })

    test('an empty runtime lists nothing', async () => {
        const {adapter} = setup(() => Response.json(page([])))
        expect(await adapter.list()).toEqual([])
    })

    test('hides deleted instances and filters by search', async () => {
        const gone = {...instance, id: 'ocid1.computecontainerinstance.oc1.iad.old', displayName: 'old', lifecycleState: 'DELETED'}
        const {adapter} = setup(() => Response.json(page([instance, gone, {...instance, id: 'ocid1.computecontainerinstance.oc1.iad.api', displayName: 'api'}])))

        expect((await adapter.list()).map((row) => row.name)).toEqual(['web', 'api'])
        expect((await adapter.list({search: 'WE'})).map((row) => row.name)).toEqual(['web'])
    })

    test('follows opc-next-page and stops on a repeated token', async () => {
        const second = {...instance, id: 'ocid1.computecontainerinstance.oc1.iad.api', displayName: 'api'}
        const {adapter, calls} = setup((path) => path.includes('page=p2')
            ? Response.json(page([second]), {headers: {'opc-next-page': 'p2'}})
            : Response.json(page([instance]), {headers: {'opc-next-page': 'p2'}}))

        expect((await adapter.list()).map((row) => row.name)).toEqual(['web', 'api'])
        expect(calls).toHaveLength(2)
    })

    test('only offers the power verbs the state allows', async () => {
        const states: Array<[string, string[]]> = [
            ['ACTIVE', ['start']],
            ['INACTIVE', ['stop', 'reboot']],
            ['CREATING', ['start', 'stop', 'reboot']],
            ['UPDATING', ['start', 'stop', 'reboot']],
        ]
        for (const [state, refused] of states) {
            const {adapter} = setup(() => Response.json(page([{...instance, lifecycleState: state}])))
            const [row] = await adapter.list()
            expect(Object.keys(row.unavailableActions ?? {}).sort()).toEqual([...refused].sort())
        }
    })
})

describe('OCI Container Instances inspect', () => {
    function runtime() {
        return (path: string): Response => {
            if (path.startsWith('/20210415/containers?')) return Response.json(page([container]))
            if (path.startsWith('/20160918/vnics/')) return Response.json({id: vnicId, subnetId: subnet, privateIp: '172.18.0.5', isPrimary: true})
            if (path === `/20210415/containerInstances/${instanceId}`) return Response.json(instance)
            return Response.json({})
        }
    }

    test('lists the containers with their image and state, and the private address', async () => {
        const {adapter, calls} = setup(runtime())
        const resource = await adapter.get(instanceId)

        expect(resource?.metadata.containers).toEqual([
            expect.objectContaining({id: containerId, name: 'nginx', image: 'nginx:1.27-alpine', state: 'ACTIVE'}),
        ])
        expect(resource?.metadata).toMatchObject({privateIp: '172.18.0.5', subnetId: subnet})
        expect(calls.some((call) => call.path.includes(`containerInstanceId=${instanceId}`))).toBe(true)
    })

    test('keeps the instance when its containers cannot be read', async () => {
        const {adapter} = setup((path) => path.startsWith('/20210415/containers?')
            ? Response.json({code: 'InternalServerError', message: 'down'}, {status: 500})
            : runtime()(path))
        const resource = await adapter.get(instanceId)

        expect(resource?.name).toBe('web')
        expect(resource?.metadata.containers).toEqual([])
        expect(resource?.metadata.containersUnavailable).toBe(true)
    })

    test('get answers null for a missing or deleted instance', async () => {
        expect(await setup(() => new Response('{}', {status: 404})).adapter.get(instanceId)).toBeNull()
        expect(await setup(() => Response.json({...instance, lifecycleState: 'DELETED'})).adapter.get(instanceId)).toBeNull()
    })

    test('refuses an id that is not a container instance OCID', async () => {
        const {adapter, calls} = setup(runtime())
        await expect(adapter.get('ocid1.instance.oc1.iad.x')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})

describe('OCI Container Instances create, delete and power', () => {
    const values = {name: 'web', image: 'nginx:1.27-alpine', subnetId: subnet, shape: 'CI.Standard.E4.Flex'}

    function createRuntime() {
        return (path: string): Response => {
            if (path.startsWith('/20160918/availabilityDomains')) return Response.json([{name: 'Floc:US-ASHBURN-AD-1'}])
            return Response.json({...instance, lifecycleState: 'CREATING'})
        }
    }

    test('creates an instance in a subnet with the first availability domain', async () => {
        const {adapter, calls} = setup(createRuntime())
        const created = await adapter.create({values: {...values, ocpus: '2', memoryInGBs: '8'}})

        expect(created).toMatchObject({id: instanceId, status: 'CREATING'})
        const post = calls.find((call) => call.path === '/20210415/containerInstances')!
        expect(JSON.parse(String(post.init.body))).toEqual({
            compartmentId: compartment,
            availabilityDomain: 'Floc:US-ASHBURN-AD-1',
            displayName: 'web',
            shape: 'CI.Standard.E4.Flex',
            shapeConfig: {ocpus: 2, memoryInGBs: 8},
            containers: [{imageUrl: 'nginx:1.27-alpine'}],
            vnics: [{subnetId: subnet}],
        })
    })

    test('defaults to one OCPU, leaves memory to the shape and honours a given domain', async () => {
        const {adapter, calls} = setup(createRuntime())
        await adapter.create({values: {...values, availabilityDomain: 'Floc:US-ASHBURN-AD-2'}})

        const post = calls.find((call) => call.path === '/20210415/containerInstances')!
        const body = JSON.parse(String(post.init.body))
        expect(body.shapeConfig).toEqual({ocpus: 1})
        expect(body.availabilityDomain).toBe('Floc:US-ASHBURN-AD-2')
        expect(calls.some((call) => call.path.startsWith('/20160918/availabilityDomains'))).toBe(false)
    })

    test('rejects bad input before calling the runtime', async () => {
        const {adapter, calls} = setup(createRuntime())
        const bad: Array<Record<string, unknown>> = [
            {...values, name: ''},
            {...values, name: 'a'.repeat(256)},
            {...values, image: ''},
            {...values, image: 'nginx latest'},
            {...values, subnetId: 'subnet'},
            {...values, shape: 'VM.Standard.E4.Flex'},
            {...values, shape: 'CI.Standard.E5.Flex'},
            {...values, ocpus: '0'},
            {...values, memoryInGBs: 'lots'},
        ]
        for (const input of bad) await expect(adapter.create({values: input})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('a runtime rejection keeps its message', async () => {
        const {adapter} = setup((path) => path.startsWith('/20160918/')
            ? Response.json([{name: 'Floc:US-ASHBURN-AD-1'}])
            : Response.json({code: 'RelatedResourceNotAuthorizedOrNotFound', message: 'subnet not found'}, {status: 400}))
        await expect(adapter.create({values})).rejects.toThrow('subnet not found')
    })

    test('deletes an instance by OCID', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 202}))
        await adapter.delete(instanceId)

        expect(calls[0].path).toBe(`/20210415/containerInstances/${instanceId}`)
        expect(calls[0].init.method).toBe('DELETE')
        await expect(adapter.delete('web')).rejects.toBeInstanceOf(ValidationError)
    })

    test('start, stop and restart post to their action', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 202}))
        await adapter.start(instanceId)
        await adapter.stop(instanceId)
        await adapter.reboot(instanceId)

        expect(calls.map((call) => `${call.init.method} ${call.path}`)).toEqual([
            `POST /20210415/containerInstances/${instanceId}/actions/start`,
            `POST /20210415/containerInstances/${instanceId}/actions/stop`,
            `POST /20210415/containerInstances/${instanceId}/actions/restart`,
        ])
    })

    test('a verb in the wrong state is a conflict', async () => {
        const {adapter} = setup(() => Response.json({code: 'IncorrectState', message: 'Container instance is INACTIVE'}, {status: 409}))
        await expect(adapter.stop(instanceId)).rejects.toBeInstanceOf(ConflictError)
    })

    test('health lists one instance', async () => {
        const {adapter, calls} = setup(() => Response.json(page([])))
        await adapter.health()
        expect(calls[0].path).toContain('limit=1')
    })
})

describe('OCI Container Instances containers and logs', () => {
    test('lists the containers of an instance as collections', async () => {
        const {adapter, calls} = setup(() => Response.json(page([container]), {headers: {'opc-next-page': 'next'}}))
        const result = await adapter.documents.listCollections(instanceId)

        expect(calls[0].path).toContain(`containerInstanceId=${instanceId}`)
        expect(result.nextCursor).toBe('next')
        expect(result.items[0]).toMatchObject({id: containerId, name: 'nginx', parentId: instanceId})
        expect(result.items[0].metadata).toMatchObject({image: 'nginx:1.27-alpine', state: 'ACTIVE'})
    })

    test('reads the log of a container, one line per item', async () => {
        const {adapter, calls} = setup((path) => path.endsWith('/actions/retrieveLogs')
            ? new Response('first\nsecond\n', {headers: {'content-type': 'text/plain'}})
            : Response.json(container))
        const result = await adapter.documents.listItems(instanceId, containerId)

        const post = calls.find((call) => call.path.endsWith('/actions/retrieveLogs'))!
        expect(post.init.method).toBe('POST')
        expect(result.items.map((item) => item.body.message)).toEqual(['first', 'second'])
        expect(result.items.map((item) => item.id)).toEqual(['0', '1'])
        expect(result.nextCursor).toBeNull()
    })

    test('keeps only the last lines of a long log, numbered from where they start', async () => {
        const lines = Array.from({length: 1500}, (_, index) => `line ${index}`).join('\n')
        const {adapter} = setup((path) => path.endsWith('/actions/retrieveLogs') ? new Response(lines) : Response.json(container))
        const result = await adapter.documents.listItems(instanceId, containerId)

        expect(result.items).toHaveLength(1000)
        expect(result.items[0]).toMatchObject({id: '500', body: {message: 'line 500'}})
        expect(result.items.at(-1)?.body.message).toBe('line 1499')
    })

    test('an empty log has no items', async () => {
        const {adapter} = setup((path) => path.endsWith('/actions/retrieveLogs') ? new Response('') : Response.json(container))
        expect((await adapter.documents.listItems(instanceId, containerId)).items).toEqual([])
    })

    test('a container of another instance is not found, and a bad id never reaches the runtime', async () => {
        const {adapter, calls} = setup(() => Response.json({...container, containerInstanceId: 'ocid1.computecontainerinstance.oc1.iad.other'}))
        await expect(adapter.documents.listItems(instanceId, containerId)).rejects.toBeInstanceOf(NotFoundError)
        calls.length = 0
        await expect(adapter.documents.listItems(instanceId, 'nginx')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})

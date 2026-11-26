import {describe, expect, spyOn, test} from 'bun:test'
import {XRayClient} from '@aws-sdk/client-xray'
import {createCloudAdapterRegistry} from './cloudProxy'
import {checkChildCapabilities} from './cloud-spi/childCapabilities'
import {isServiceType} from './cloud-spi/serviceCatalog'
import {CloudProxyService} from './service/CloudProxyService'
import {CloudAdapterRegistry} from './registry/CloudAdapterRegistry'
import type {CloudProvider, CloudResource, CloudServiceAdapter, CloudServiceType, DatabaseActionName, KubernetesActionName, ResourceActionName, ResourceQuery, ServiceSchema} from './cloud-spi/types'

/**
 * Guards the schema-to-implementation contract for every registered adapter.
 *
 * A schema is a promise to the frontend: it decides which controls render and
 * which are greyed out. Three separate bugs came from breaking that promise —
 * networking advertised create/delete as available while the adapter threw,
 * serverless shipped an invoke panel against an adapter with no invoke, and the
 * Azure serverless adapter was advertised as available against a runtime that
 * answers 501. These tests make the contract mechanical instead of a convention.
 */

const CLOUDS: CloudProvider[] = ['aws', 'azure', 'gcp', 'oci']

/** Adapter method that must exist for a capability to claim `available`. */
const METHOD_FOR_ACTION: Record<ResourceActionName, keyof CloudServiceAdapter> = {
    list: 'list',
    create: 'create',
    update: 'update',
    delete: 'delete',
    inspect: 'get',
    encrypt: 'encrypt',
    decrypt: 'decrypt',
    rotate: 'rotate',
    sign: 'sign',
    verify: 'verify',
    cancelDeletion: 'cancelDeletion',
    recover: 'recover',
    purgeDeleted: 'purgeDeleted',
    revealValue: 'revealValue',
    setValue: 'setValue',
    invoke: 'invoke',
    start: 'start',
    stop: 'stop',
    reboot: 'reboot',
    updateTags: 'updateTags',
    setKeyUsage: 'setUsage',
    setKeyPolicy: 'setPolicy',
    setKeyReplication: 'setReplication',
    sendMessage: 'sendMessage',
    receiveMessages: 'receiveMessages',
    deleteMessage: 'deleteMessage',
    purgeQueue: 'purgeQueue',
    putMessages: 'putMessages',
    readMessages: 'readMessages',
    emptyBucket: 'emptyBucket',
}

const METHOD_FOR_DATABASE_ACTION = {
    listSnapshots: 'listDatabaseSnapshots',
    createSnapshot: 'createDatabaseSnapshot',
    deleteSnapshot: 'deleteDatabaseSnapshot',
    restoreSnapshot: 'restoreDatabaseSnapshot',
} satisfies Record<DatabaseActionName, keyof CloudServiceAdapter>

const METHOD_FOR_KUBERNETES_ACTION: Record<KubernetesActionName, keyof CloudServiceAdapter> = {
    listNodegroups: 'listKubernetesNodegroups',
    createNodegroup: 'createKubernetesNodegroup',
    deleteNodegroup: 'deleteKubernetesNodegroup',
    listFargateProfiles: 'listKubernetesFargateProfiles',
    createFargateProfile: 'createKubernetesFargateProfile',
    deleteFargateProfile: 'deleteKubernetesFargateProfile',
}

const registry = createCloudAdapterRegistry()

function registeredAdapters(): Array<{cloud: CloudProvider; adapter: CloudServiceAdapter}> {
    return CLOUDS.flatMap((cloud) =>
        registry.servicesFor(cloud).map((service) => ({cloud, adapter: adapterFor(cloud, service)})),
    )
}

function adapterFor(cloud: CloudProvider, service: CloudServiceType): CloudServiceAdapter {
    const adapter = registry.get(cloud, service)
    if (!adapter) throw new Error(`expected an adapter for ${cloud}/${service}`)
    return adapter
}

describe('registered adapters honour their schema', () => {
    const adapters = registeredAdapters()

    test('at least one adapter is registered for every cloud', () => {
        for (const cloud of CLOUDS) {
            expect(adapters.filter((entry) => entry.cloud === cloud).length).toBeGreaterThan(0)
        }
    })

    for (const {cloud, adapter} of adapters) {
        const label = `${cloud}/${adapter.service}`

        test(`${label} formats every Created column as a date`, () => {
            const unformatted: string[] = []
            const walk = (value: unknown): void => {
                if (Array.isArray(value)) return value.forEach(walk)
                if (!value || typeof value !== 'object') return
                const node = value as Record<string, unknown>
                // A column has a label and no input type; a create field has a type.
                if (node.name === 'createdAt' && 'label' in node && !('type' in node) && node.format === undefined) {
                    unformatted.push(String(node.label))
                }
                Object.values(node).forEach(walk)
            }
            walk(adapter.schema())
            expect(unformatted).toEqual([])
        })

        test(`${label} schema identifies itself consistently`, () => {
            const schema = adapter.schema()
            expect(schema.cloud).toBe(adapter.cloud)
            expect(schema.service).toBe(adapter.service)
            expect(isServiceType(schema.service)).toBe(true)
            expect(schema.displayName.length).toBeGreaterThan(0)
        })

        test(`${label} implements every action it advertises`, () => {
            for (const action of adapter.schema().actions) {
                const method = METHOD_FOR_ACTION[action]
                expect(typeof adapter[method]).toBe('function')
            }
        })

        test(`${label} implements every capability it marks available`, () => {
            const capabilities = adapter.schema().capabilities?.resourceActions ?? []
            const claimed = capabilities.filter((capability) => capability.status === 'available')

            for (const capability of claimed) {
                const method = METHOD_FOR_ACTION[capability.name]
                expect(
                    typeof adapter[method],
                    `${label} advertises ${capability.name} as available but has no ${String(method)}()`,
                ).toBe('function')
            }

            const databaseCapabilities = adapter.schema().capabilities?.databaseActions ?? []
            const databaseClaims = databaseCapabilities.filter(
                (capability) => capability.status === 'available' || (capability.status === 'partial' && capability.enabled),
            )
            for (const capability of databaseClaims) {
                const method = METHOD_FOR_DATABASE_ACTION[capability.name]
                expect(
                    typeof adapter[method],
                    `${label} advertises ${capability.name} as ${capability.status} but has no ${String(method)}()`,
                ).toBe('function')
            }

            const kubernetesCapabilities = adapter.schema().capabilities?.kubernetesActions ?? []
            const kubernetesClaims = kubernetesCapabilities.filter((capability) => capability.status === 'available')
            for (const capability of kubernetesClaims) {
                const method = METHOD_FOR_KUBERNETES_ACTION[capability.name]
                expect(
                    typeof adapter[method],
                    `${label} advertises ${capability.name} as available but has no ${String(method)}()`,
                ).toBe('function')
            }
        })

        test(`${label} child collections match their advertised capabilities`, () => {
            expect(checkChildCapabilities(adapter), `${label} child capability mismatch`).toEqual([])
        })

        test(`${label} explains every capability it does not fully support`, () => {
            const capabilities = [
                ...(adapter.schema().capabilities?.resourceActions ?? []),
                ...(adapter.schema().capabilities?.objectActions ?? []),
                ...(adapter.schema().capabilities?.databaseActions ?? []),
                ...(adapter.schema().capabilities?.kubernetesActions ?? []),
                ...(adapter.schema().capabilities?.collectionActions ?? []),
                ...(adapter.schema().capabilities?.itemActions ?? []),
            ]

            for (const capability of capabilities) {
                if (capability.status === 'available') continue
                expect(
                    capability.reason?.length ?? 0,
                    `${label} capability ${capability.name} is ${capability.status} with no reason`,
                ).toBeGreaterThan(0)
            }
        })

        test(`${label} declares object capabilities only when it can serve them`, () => {
            const objectActions = adapter.schema().capabilities?.objectActions ?? []
            if (objectActions.length === 0) return

            // An object-action block means the resource is a container of objects.
            expect(typeof adapter.listObjects).toBe('function')
        })

        test(`${label} columns resolve to a path`, () => {
            for (const column of adapter.schema().columns) {
                expect((column.path ?? column.name).length).toBeGreaterThan(0)
            }
        })
    }
})

describe('adapters report the region the registry is built for', () => {
    test('X-Ray lists traces in the region a request names, not the process default', async () => {
        const send = spyOn(XRayClient.prototype, 'send').mockResolvedValue(
            {TraceSummaries: [{Id: '1-5f3b8a0e-3c9d4d8e9b7a2c1d4e5f6a7b', StartTime: new Date(), Duration: 0.25}]} as never)
        try {
            const xray = createCloudAdapterRegistry(undefined, 'eu-west-1').get('aws', 'xray')
            if (!xray) throw new Error('expected an X-Ray adapter')
            expect((await xray.list()).map((trace) => trace.region)).toEqual(['eu-west-1'])
        } finally {
            send.mockRestore()
        }
    })
})

describe('adapter capability advertisements match the runtime reality', () => {
    test('registers CloudWatch alongside CloudWatch Logs', () => {
        expect(adapterFor('aws', 'logs').schema().displayName).toBe('CloudWatch Logs')
        expect(adapterFor('aws', 'cloudwatch').schema().displayName).toBe('CloudWatch Alarms')
    })

    test('registers SNS without replacing the SQS messaging adapter', () => {
        expect(adapterFor('aws', 'messaging').schema().displayName).toBe('AWS SQS')
        expect(adapterFor('aws', 'sns').schema().displayName).toBe('Amazon SNS')
    })

    test('AWS database advertises instance and snapshot capabilities', () => {
        const schema = adapterFor('aws', 'database').schema()

        expect(schema.actions).toEqual(['list', 'create', 'update', 'delete', 'inspect'])
        expect(schema.capabilities?.resourceActions?.map(({name, enabled, status, runtimeRequired}) => ({
            name,
            enabled,
            status,
            runtimeRequired,
        }))).toEqual([
            {name: 'list', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'create', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'update', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'delete', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'inspect', enabled: true, status: 'available', runtimeRequired: true},
        ])
        expect(schema.capabilities?.resourceActions?.find(({name}) => name === 'create')?.label).toBe('Create DB instance')
        expect(schema.capabilities?.resourceActions?.find(({name}) => name === 'update')?.label).toBe('Update DB instance')
        expect(schema.capabilities?.databaseActions).toEqual([
            {
                name: 'listSnapshots',
                label: 'List DB snapshots',
                enabled: true,
                status: 'available',
                runtimeRequired: true,
            },
            {
                name: 'createSnapshot',
                label: 'Create DB snapshot',
                enabled: true,
                status: 'available',
                runtimeRequired: true,
            },
            {
                name: 'deleteSnapshot',
                label: 'Delete DB snapshot',
                enabled: true,
                status: 'available',
                runtimeRequired: true,
            },
            {
                name: 'restoreSnapshot',
                label: 'Restore DB instance from snapshot',
                enabled: true,
                status: 'available',
                runtimeRequired: true,
            },
        ])
    })

    test('AWS serverless advertises invoke and implements it', () => {
        const adapter = adapterFor('aws', 'serverless')
        const invoke = adapter.schema().capabilities?.resourceActions?.find((c) => c.name === 'invoke')

        expect(invoke?.status).toBe('available')
        expect(typeof adapter.invoke).toBe('function')
    })

    test('AWS networking does not advertise create or delete as available', () => {
        const adapter = adapterFor('aws', 'networking')
        const actions = adapter.schema().capabilities?.resourceActions ?? []

        for (const name of ['create', 'delete'] as const) {
            const capability = actions.find((c) => c.name === name)
            expect(capability?.status).not.toBe('available')
            expect(capability?.reason).toBeTruthy()
        }
    })

    test('Azure serverless is available now that Floci-AZ serves Functions', () => {
        expect(adapterFor('azure', 'serverless').descriptorOverride?.()).toBeUndefined()
    })
})

describe('key usage is reached through the adapter interface', () => {
    test('a payment key advertises setKeyUsage and its adapter implements it', () => {
        const adapter = adapterFor('aws', 'paymentcryptography')
        const capability = adapter.schema().capabilities?.resourceActions?.find((each) => each.name === 'setKeyUsage')
        expect(capability).toMatchObject({status: 'available', enabled: true, runtimeRequired: true})
        expect(typeof adapter.setUsage).toBe('function')
    })

    test('every adapter that can set key usage advertises it, so the console offers the control', () => {
        for (const {cloud, adapter} of registeredAdapters()) {
            if (typeof adapter.setUsage !== 'function') continue
            const service = `${cloud}/${adapter.service}`
            const names = (adapter.schema().capabilities?.resourceActions ?? []).map((each) => each.name)
            expect({service, advertised: names.includes('setKeyUsage')}).toEqual({service, advertised: true})
        }
    })
})

describe('CloudProxyService.resourceCounts', () => {
    function schema(cloud: CloudProvider, service: CloudServiceType): ServiceSchema {
        return {
            cloud, service, displayName: String(service), fields: [], actions: ['list'],
            capabilities: {resourceActions: [{name: 'list', label: 'List', enabled: true, status: 'available'}]},
            filters: [], columns: [{name: 'id', label: 'ID'}],
        }
    }
    function resource(id: string, service: CloudServiceType): CloudResource {
        return {id, name: id, cloud: 'aws', service, type: service, region: 'us-east-1', createdAt: null, metadata: {}}
    }

    test('returns counts and isolates adapter errors', async () => {
        const registry = new CloudAdapterRegistry([
            {
                cloud: 'aws', service: 'storage', schema: () => schema('aws', 'storage'),
                list: async () => [resource('b1', 'storage')],
                get: async () => null, create: async () => resource('b1', 'storage'), delete: async () => {},
            } as unknown as CloudServiceAdapter,
            {
                cloud: 'aws', service: 'database', schema: () => schema('aws', 'database'),
                list: async (_q?: ResourceQuery) => { throw new Error('db down') },
                get: async () => null, create: async () => resource('db1', 'database'), delete: async () => {},
            } as unknown as CloudServiceAdapter,
        ])
        const svc = new CloudProxyService(registry)

        const counts = await svc.resourceCounts('aws')
        expect(counts).toContainEqual({cloud: 'aws', service: 'storage', count: 1})
        expect(counts.find((c) => c.service === 'database')?.error).toContain('db down')
    })

    test('uses adapter count() when available', async () => {
        let listCalls = 0
        const registry = new CloudAdapterRegistry([
            {
                cloud: 'aws', service: 'storage', schema: () => schema('aws', 'storage'),
                list: async () => { listCalls++; return [resource('b1', 'storage')] },
                count: async () => 7,
                get: async () => null, create: async () => resource('b1', 'storage'), delete: async () => {},
            } as unknown as CloudServiceAdapter,
        ])
        const svc = new CloudProxyService(registry)

        const counts = await svc.resourceCounts('aws')
        expect(counts).toEqual([{cloud: 'aws', service: 'storage', count: 7}])
        expect(listCalls).toBe(0)
    })

    test('caches counts and invalidateResourceCounts clears cache', async () => {
        let countCalls = 0
        const registry = new CloudAdapterRegistry([
            {
                cloud: 'aws', service: 'storage', schema: () => schema('aws', 'storage'),
                list: async () => [resource('b1', 'storage')],
                count: async () => { countCalls++; return 1 },
                get: async () => null, create: async () => resource('b1', 'storage'), delete: async () => {},
            } as unknown as CloudServiceAdapter,
        ])
        const svc = new CloudProxyService(registry)

        await svc.resourceCounts('aws')
        await svc.resourceCounts('aws')
        expect(countCalls).toBe(1)

        svc.invalidateResourceCounts('aws')
        await svc.resourceCounts('aws')
        expect(countCalls).toBe(2)
    })

    test('createResource invalidates cached counts', async () => {
        let countCalls = 0
        const registry = new CloudAdapterRegistry([
            {
                cloud: 'aws', service: 'storage', schema: () => schema('aws', 'storage'),
                list: async () => [resource('b1', 'storage')],
                count: async () => { countCalls++; return 1 },
                get: async () => null, create: async () => resource('b1', 'storage'), delete: async () => {},
            } as unknown as CloudServiceAdapter,
        ])
        const svc = new CloudProxyService(registry)

        await svc.resourceCounts('aws')
        expect(countCalls).toBe(1)

        await svc.createResource('aws', 'storage', {values: {name: 'b1'}})
        await svc.resourceCounts('aws')
        expect(countCalls).toBe(2)
    })
})

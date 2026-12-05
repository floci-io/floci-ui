import {describe, expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {CloudAdapterRegistry} from '../registry/CloudAdapterRegistry'
import {CloudProxyService} from './CloudProxyService'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'
import type {CloudProvider, CloudServiceAdapter, ExportedKeyMaterial} from '../cloud-spi/types'
import type {RuntimeProbe} from './runtimeProbe'

/**
 * The doc block that sits above each method of a file, by the method's name.
 *
 * <p>A block that documents nothing is a block stacked on another one, so the
 * map says where the blocks of the file really are.
 */
function documentedMethods(source: string): Map<string, string> {
    const documented = new Map<string, string>()
    const pattern = /((?:\/\*\*[\s\S]*?\*\/\s*)+)(?:public |private |protected )?(?:async )?([A-Za-z_]\w*)\s*\(/g
    for (const match of source.matchAll(pattern)) {
        documented.set(match[2], match[1])
    }
    return documented
}

/** Runtime probes make real HTTP calls, so the tests hand the service idle ones. */
function stubProbes(): Record<CloudProvider, RuntimeProbe> {
    const reachable: RuntimeProbe = async () => {}
    return {aws: reachable, azure: reachable, gcp: reachable, oci: reachable}
}

/** An adapter for the payment cryptography service, with the settings it is given. */
function paymentAdapter(settings: Partial<CloudServiceAdapter> = {}): CloudServiceAdapter {
    return {
        cloud: 'aws',
        service: 'paymentcryptography',
        schema: () => ({
            cloud: 'aws',
            service: 'paymentcryptography',
            displayName: 'Payment Cryptography',
            fields: [],
            actions: ['list', 'create', 'delete', 'inspect'],
            filters: [],
            columns: [],
        }),
        list: async () => [],
        get: async () => null,
        create: async () => ({
            id: 'key/abc',
            name: 'abc',
            cloud: 'aws',
            service: 'paymentcryptography',
            type: 'key',
            region: 'us-east-1',
            createdAt: null,
            metadata: {},
        }),
        delete: async () => {},
        ...settings,
    } as CloudServiceAdapter
}

/** The service that dispatches to the adapters it is given. */
function serviceWith(adapters: CloudServiceAdapter[]): CloudProxyService {
    return new CloudProxyService(new CloudAdapterRegistry(adapters), stubProbes())
}

/** The material an export answers with. */
/** The material an export answers with. */
const material: ExportedKeyMaterial = {
    keyMaterial: 'D0112K1AB00E0000',
    format: 'TR31_KEY_BLOCK',
    wrappingKeyArn: null,
    keyCheckValue: null,
}

describe('the doc blocks of the service', () => {
    test('every block sits above the method it documents', () => {
        const source = readFileSync(new URL('./CloudProxyService.ts', import.meta.url), 'utf8')
        const documented = documentedMethods(source)

        // The policy's block sits above the method that sets a policy and the
        // usage's above the method that sets a usage: a block stacked on
        // another one documents neither.
        expect(documented.get('setPaymentCryptographyKeyPolicy')).toContain(
            'The policy that lets another account use a key.',
        )
        expect(documented.get('setPaymentCryptographyKeyUsage')).toContain('Whether a key may be used.')
        expect(documented.get('setPaymentCryptographyKeyUsage')).not.toContain(
            'The policy that lets another account use a key.',
        )
    })
})

describe('the settings of a payment key', () => {
    test('a refusal to set a policy names the setting that was refused', async () => {
        const service = serviceWith([paymentAdapter()])

        // The refusal says what was refused, the way the other refusals of the
        // service do, so the caller is not left with a refusal that names
        // nothing.
        await expect(
            service.setPaymentCryptographyKeyPolicy('aws', 'paymentcryptography', 'key/abc', {}),
        ).rejects.toThrow('Setting a key policy is not supported for aws/paymentcryptography')
    })

    test('the settings are dispatched in one place', () => {
        const source = readFileSync(new URL('./CloudProxyService.ts', import.meta.url), 'utf8')

        // The adapter's own methods are declared on the adapter, so the
        // dispatch that reaches them is written once and the settings cannot
        // drift apart.
        expect(source.match(/adapter\[method\]/g)?.length ?? 0).toBe(1)
    })

    test('each setting reaches the adapter method of its own', async () => {
        const seen: string[] = []
        const service = serviceWith([
            paymentAdapter({
                setUsage: async () => {
                    seen.push('setUsage')
                },
                setPolicy: async () => {
                    seen.push('setPolicy')
                },
            } as Partial<CloudServiceAdapter>),
        ])

        await service.setPaymentCryptographyKeyUsage('aws', 'paymentcryptography', 'key/abc', {enabled: 'true'})
        await service.setPaymentCryptographyKeyPolicy('aws', 'paymentcryptography', 'key/abc', {policy: '{}'})

        expect(seen).toEqual(['setUsage', 'setPolicy'])
    })

    test('a setting of a key is refused for any other service', async () => {
        let called = false
        const service = serviceWith([
            paymentAdapter({
                setPolicy: async () => {
                    called = true
                },
            } as Partial<CloudServiceAdapter>),
            {
                cloud: 'aws',
                service: 'storage',
                schema: () => ({
                    cloud: 'aws',
                    service: 'storage',
                    displayName: 'Storage',
                    fields: [],
                    actions: ['list'],
                    filters: [],
                    columns: [],
                }),
                list: async () => [],
                get: async () => null,
                create: async () => {
                    throw new Error('not used')
                },
                delete: async () => {},
                setPolicy: async () => {
                    called = true
                },
            } as unknown as CloudServiceAdapter,
        ])

        // The route that reaches the setting is registered for every cloud and
        // service, so an adapter that grows a method of the same name for
        // another purpose must not be written to with a payment setting.
        await expect(
            service.setPaymentCryptographyKeyPolicy('aws', 'storage', 'bucket-a', {policy: '{}'}),
        ).rejects.toThrow('Setting a key policy is not supported for aws/storage')
        expect(called).toBe(false)
    })
})

describe('runtime status', () => {
    test('carries the upgrade hint of a runtime that answered only its legacy health path', async () => {
        const hint = 'Floci-GCP answers only the legacy /_floci-gcp/health'
        const service = new CloudProxyService(new CloudAdapterRegistry([]), {
            ...stubProbes(),
            gcp: async () => ({hint}),
        }, null)

        expect(await service.status('gcp')).toMatchObject({runtime: 'reachable', error: null, hint})
        expect(await service.status('aws')).not.toHaveProperty('hint')
    })
})

describe('the material a key leaves under', () => {
    test('the body reaches the adapter as a checked string', async () => {
        const seen: Array<{id: string; input: {wrappingKeyArn: string}}> = []
        const service = serviceWith([
            paymentAdapter({
                exportKey: async (id: string, input: {wrappingKeyArn: string}) => {
                    seen.push({id, input})
                    return material
                },
            } as Partial<CloudServiceAdapter>),
        ])

        const exported = await service.exportPaymentCryptographyKey(
            'aws',
            'paymentcryptography',
            'key/abc',
            {wrappingKeyArn: '  key/def  '},
        )

        expect(seen[0]).toEqual({id: 'key/abc', input: {wrappingKeyArn: 'key/def'}})
        expect(exported).toEqual(material)
    })

    test('a body that does not hold a string is refused', async () => {
        const service = serviceWith([
            paymentAdapter({
                exportKey: async () => material,
            } as Partial<CloudServiceAdapter>),
        ])

        // The body arrives from a route that casts it, so the service checks it
        // rather than handing the adapter a value that is not a string.
        await expect(
            service.exportPaymentCryptographyKey('aws', 'paymentcryptography', 'key/abc', {
                wrappingKeyArn: 42 as unknown as string,
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            service.exportPaymentCryptographyKey('aws', 'paymentcryptography', 'key/abc', {
                wrappingKeyArn: '   ' as unknown as string,
            }),
        ).rejects.toBeInstanceOf(ValidationError)
    })

    test('a service that is not the payment cryptography service does not export keys', async () => {
        const service = serviceWith([paymentAdapter()])

        // The route that reaches the export is registered for every service, so
        // the service is named here rather than taken from the request.
        await expect(
            service.exportPaymentCryptographyKey('aws', 'kms', 'key/abc', {wrappingKeyArn: 'key/def'}),
        ).rejects.toThrow('Exporting a key is not supported for aws/kms')
    })

    test('a service that does not export keys says so', async () => {
        const service = serviceWith([paymentAdapter()])

        await expect(
            service.exportPaymentCryptographyKey('aws', 'paymentcryptography', 'key/abc', {
                wrappingKeyArn: 'key/def',
            }),
        ).rejects.toBeInstanceOf(NotSupportedError)
    })
})

describe('the service list', () => {
    test('marks the services whose resources belong to no region on that cloud', async () => {
        const service = new CloudProxyService(new CloudAdapterRegistry([]), stubProbes(), null)
        const global = async (cloud: CloudProvider) =>
            (await service.services(cloud)).filter((d) => d.global).map((d) => d.service).sort()

        expect(await global('aws')).toEqual(['cdn', 'dns', 'email', 'identity', 'storage'])
        expect(await global('azure')).toEqual([])
    })
})

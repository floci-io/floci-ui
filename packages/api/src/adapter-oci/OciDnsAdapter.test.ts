import {afterEach, describe, expect, test} from 'bun:test'
import {OciDnsAdapter} from './OciDnsAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const globalZone = {
    id: 'ocid1.dns-zone.oc1.iad.shop',
    name: 'shop.example',
    scope: 'GLOBAL',
    zoneType: 'PRIMARY',
    lifecycleState: 'ACTIVE',
    serial: 3,
    version: '3',
    viewId: null,
    compartmentId: compartment,
    timeCreated: '2026-12-16T20:58:09.243Z',
}
const privateZone = {...globalZone, id: 'ocid1.dns-zone.oc1.iad.corp', name: 'corp.internal', scope: 'PRIVATE', serial: 1, viewId: 'ocid1.dnsview.oc1.iad.v'}
const nsRecord = {domain: 'shop.example', rtype: 'NS', ttl: 86400, rdata: 'ns1.dns.localhost.floci.io.', isProtected: true}
const aRecord = {domain: 'www.shop.example', rtype: 'A', ttl: 300, rdata: '10.0.0.1', isProtected: false}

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
    return {calls, adapter: new OciDnsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

describe('OCI DNS', () => {
    test('lists global and private zones with scope and serial', async () => {
        const {adapter, calls} = setup(() => Response.json([globalZone, privateZone]))

        const zones = await adapter.list()

        expect(zones.map((zone) => [zone.name, zone.metadata.scope, zone.metadata.serial, zone.status])).toEqual([
            ['shop.example', 'GLOBAL', 3, 'ACTIVE'],
            ['corp.internal', 'PRIVATE', 1, 'ACTIVE'],
        ])
        expect(calls[0].path).toBe(`/20180115/zones?compartmentId=${encodeURIComponent(compartment)}`)
    })

    test('an empty compartment stays empty and search matches the zone name', async () => {
        expect(await setup(() => Response.json([])).adapter.list()).toEqual([])
        const {adapter} = setup(() => Response.json([globalZone, privateZone]))
        expect((await adapter.list({search: 'CORP'})).map((zone) => zone.name)).toEqual(['corp.internal'])
    })

    test('inspect lists records with domain, type, TTL and RDATA across pages', async () => {
        const {adapter, calls} = setup((path) => {
            if (path.includes('/records?page=p2')) return Response.json({items: [aRecord]})
            if (path.includes('/records')) return Response.json({items: [nsRecord]}, {headers: {'opc-next-page': 'p2'}})
            return Response.json(globalZone)
        })

        const zone = await adapter.get(globalZone.id)

        expect(zone?.metadata.records).toEqual([nsRecord, aRecord])
        expect(zone?.metadata.recordCount).toBe(2)
        expect(calls.map((call) => call.path)).toEqual([
            `/20180115/zones/${globalZone.id}`,
            `/20180115/zones/${globalZone.id}/records`,
            `/20180115/zones/${globalZone.id}/records?page=p2`,
        ])
    })

    test('a repeated record page token is an error, not a complete list', async () => {
        const {adapter} = setup((path) => {
            if (path.includes('/records')) return Response.json({items: [nsRecord]}, {headers: {'opc-next-page': 'p2'}})
            return Response.json(globalZone)
        })

        await expect(adapter.get(globalZone.id)).rejects.toThrow('repeated the record page')
    })

    test('accepts the underscore labels the runtime accepts', async () => {
        const {adapter, calls} = setup(() => Response.json(globalZone, {status: 200}))

        await adapter.create({values: {name: '_dmarc.example.com'}})

        expect(JSON.parse(String(calls.at(-1)?.init.body)).name).toBe('_dmarc.example.com')
    })

    test('a missing zone is null and a non zone id is refused', async () => {
        const {adapter} = setup(() => Response.json({code: 'NotAuthorizedOrNotFound', message: 'not found'}, {status: 404}))
        expect(await adapter.get(globalZone.id)).toBeNull()
        await expect(adapter.get('shop.example')).rejects.toBeInstanceOf(ValidationError)
    })

    test('creates a global primary zone, without the trailing dot', async () => {
        const {adapter, calls} = setup(() => Response.json(globalZone, {status: 201}))

        const created = await adapter.create({values: {name: ' Shop.Example. '}})

        expect(calls[0].init.method).toBe('POST')
        expect(calls[0].path).toBe('/20180115/zones')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({name: 'shop.example', zoneType: 'PRIMARY', compartmentId: compartment})
        expect(created).toMatchObject({id: globalZone.id, type: 'zone', metadata: {scope: 'GLOBAL'}})
    })

    test('a taken zone name is a conflict', async () => {
        const {adapter} = setup(() => Response.json({code: 'Conflict', message: 'A zone named shop.example already exists'}, {status: 409}))
        await expect(adapter.create({values: {name: 'shop.example'}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('rejects an invalid name before a request', async () => {
        const {adapter, calls} = setup(() => Response.json({}))
        for (const name of [undefined, '', 'bad name.example', '-shop.example', 'shop-.example', 'example..com', `${'a'.repeat(64)}.com`, 'a'.repeat(254)]) {
            await expect(adapter.create({values: {name}})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('deletes a zone by its OCID', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204}))
        await adapter.delete(privateZone.id)
        expect(calls[0]).toMatchObject({path: `/20180115/zones/${privateZone.id}`, init: {method: 'DELETE'}})
        await expect(adapter.delete('shop.example')).rejects.toBeInstanceOf(ValidationError)
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = setup(() => Response.json([])).adapter.schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual(schema.actions)
    })
})

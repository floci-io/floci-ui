import {afterEach, describe, expect, test} from 'bun:test'
import {GcpCloudDnsAdapter} from './GcpCloudDnsAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4588'
const ZONES = '/dns/v1/projects/floci-local/managedZones'

afterEach(() => {
    globalThis.fetch = originalFetch
})

interface Sent {
    method: string
    url: string
    body?: Record<string, unknown>
}

function record(respond: (sent: Sent) => Response): Sent[] {
    const calls: Sent[] = []
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const sent = {
            method: init?.method ?? 'GET',
            url: String(input).replace(ENDPOINT, ''),
            body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
        }
        calls.push(sent)
        return respond(sent)
    }) as unknown as typeof fetch
    return calls
}

function adapter(): GcpCloudDnsAdapter {
    return new GcpCloudDnsAdapter(new GcpRestRuntimeClient(ENDPOINT, 'floci-local', 'us-central1'))
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}})
}

const publicZone = {
    kind: 'dns#managedZone',
    id: '8197469694634587035',
    name: 'shop',
    dnsName: 'shop.example.',
    description: 'storefront',
    visibility: 'public',
    nameServers: ['ns-cloud-a1.googledomains.com.'],
    creationTime: '2026-12-16T20:49:28.797Z',
}
const privateZone = {...publicZone, id: '42', name: 'internal', dnsName: 'corp.internal.', description: '', visibility: 'private'}

describe('GcpCloudDnsAdapter', () => {
    test('lists public and private zones across pages', async () => {
        const calls = record((sent) =>
            sent.url.includes('pageToken=next')
                ? json({managedZones: [privateZone]})
                : json({managedZones: [publicZone], nextPageToken: 'next'}),
        )

        const zones = await adapter().list()

        expect(zones.map((zone) => [zone.id, zone.metadata.dnsName, zone.metadata.visibility])).toEqual([
            ['shop', 'shop.example.', 'public'],
            ['internal', 'corp.internal.', 'private'],
        ])
        expect(zones[1].metadata.description).toBeNull()
        expect(calls.map((call) => call.url)).toEqual([ZONES, `${ZONES}?pageToken=next`])
    })

    test('an empty project stays empty, and search matches the zone or DNS name', async () => {
        record(() => json({kind: 'dns#managedZonesListResponse', managedZones: []}))
        expect(await adapter().list()).toEqual([])

        record(() => json({managedZones: [publicZone, privateZone]}))
        expect((await adapter().list({search: 'corp.'})).map((zone) => zone.id)).toEqual(['internal'])
        expect((await adapter().list({search: 'SHOP'})).map((zone) => zone.id)).toEqual(['shop'])
    })

    test('inspect lists the record sets with type, TTL and data', async () => {
        const calls = record((sent) =>
            sent.url.includes('/rrsets')
                ? json({
                      rrsets: [
                          {name: 'shop.example.', type: 'NS', ttl: 21600, rrdatas: ['ns-cloud-a1.googledomains.com.']},
                          {name: 'www.shop.example.', type: 'A', ttl: 300, rrdatas: ['10.0.0.1']},
                      ],
                  })
                : json(publicZone),
        )

        const zone = await adapter().get('shop')

        expect(calls.map((call) => call.url)).toEqual([`${ZONES}/shop`, `${ZONES}/shop/rrsets`])
        expect(zone?.metadata.recordSets).toEqual([
            {name: 'shop.example.', type: 'NS', ttl: 21600, rrdatas: ['ns-cloud-a1.googledomains.com.']},
            {name: 'www.shop.example.', type: 'A', ttl: 300, rrdatas: ['10.0.0.1']},
        ])
        expect(zone?.metadata.recordCount).toBe(2)
    })

    test('a missing zone is null', async () => {
        record(() => json({error: {code: 404, message: "The 'parameters.managedZone' resource named 'ghost' does not exist."}}, 404))
        expect(await adapter().get('ghost')).toBeNull()
    })

    test('creates a zone, adding the trailing dot Cloud DNS requires', async () => {
        const calls = record(() => json(publicZone))

        const created = await adapter().create({values: {name: ' shop ', dnsName: 'Shop.Example', description: ' storefront '}})

        expect(calls[0].method).toBe('POST')
        expect(calls[0].url).toBe(ZONES)
        expect(calls[0].body).toEqual({name: 'shop', dnsName: 'shop.example.', description: 'storefront', visibility: 'public'})
        expect(created).toMatchObject({id: 'shop', type: 'managed-zone', metadata: {visibility: 'public'}})
    })

    test('sends an empty description and a private visibility when asked', async () => {
        const calls = record(() => json(privateZone))

        await adapter().create({values: {name: 'internal', dnsName: 'corp.internal.', visibility: 'private'}})

        expect(calls[0].body).toEqual({name: 'internal', dnsName: 'corp.internal.', description: '', visibility: 'private'})
    })

    test('a taken zone name is a conflict', async () => {
        record(() => json({error: {code: 409, message: "The resource 'entity.managedZone' named 'shop' already exists"}}, 409))
        await expect(adapter().create({values: {name: 'shop', dnsName: 'shop.example.'}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('rejects invalid input before a request', async () => {
        const calls = record(() => json({}))
        const invalid = [
            {dnsName: 'shop.example.'},
            {name: 'Shop', dnsName: 'shop.example.'},
            {name: '1shop', dnsName: 'shop.example.'},
            {name: 'shop-', dnsName: 'shop.example.'},
            {name: 'shop'},
            {name: 'shop', dnsName: 'bad name.'},
            {name: 'shop', dnsName: 'a..b.com.'},
            {name: 'shop', dnsName: 'foo.-example.'},
            {name: 'shop', dnsName: `${'a'.repeat(64)}.com.`},
            {name: 'shop', dnsName: 'shop.example.', visibility: 'internal'},
        ]

        for (const values of invalid) {
            await expect(adapter().create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('deletes a zone and surfaces the runtime refusal for a zone with records', async () => {
        const calls = record(() => json({}))
        await adapter().delete('shop')
        expect(calls[0]).toMatchObject({method: 'DELETE', url: `${ZONES}/shop`})

        record(() =>
            json({error: {code: 400, message: "The resource named 'shop' cannot be deleted because it contains one or more 'resource records'."}}, 400),
        )
        await expect(adapter().delete('shop')).rejects.toThrow('contains one or more')
    })

    test('is coming soon on a runtime whose health report has no Cloud DNS', async () => {
        record((sent) =>
            sent.url.endsWith('/_floci/health') ? json({services: {storage: 'running', compute: 'running'}}) : json({}),
        )
        expect(await adapter().resolveDescriptorOverride()).toMatchObject({availability: 'coming_soon'})

        record((sent) => (sent.url.endsWith('/_floci/health') ? json({services: {clouddns: 'running'}}) : json({})))
        expect(await adapter().resolveDescriptorOverride()).toEqual({})
    })

    test('is coming soon when the health report lists Cloud DNS but it is not running', async () => {
        record((sent) => (sent.url.endsWith('/_floci/health') ? json({services: {clouddns: 'available'}}) : json({})))
        expect(await adapter().resolveDescriptorOverride()).toMatchObject({availability: 'coming_soon'})
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = adapter().schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual(schema.actions)
    })
})

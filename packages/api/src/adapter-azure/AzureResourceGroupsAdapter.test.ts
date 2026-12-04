import {afterEach, describe, expect, test} from 'bun:test'
import {AzureResourceGroupsAdapter} from './AzureResourceGroupsAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const SUB = '00000000-0000-0000-0000-000000000001'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzureResourceGroupsAdapter {
    return new AzureResourceGroupsAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

interface Call {
    method: string
    url: string
    body?: unknown
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function group(name = 'rg-app', location = 'eastus') {
    return {
        id: `/subscriptions/${SUB}/resourceGroups/${name}`,
        name,
        type: 'Microsoft.Resources/resourceGroups',
        location,
        tags: {env: 'dev'},
        properties: {provisioningState: 'Succeeded'},
    }
}

/** Routes each request to what the runtime answers for it, recording what was sent. */
function runtimeStub(initial: unknown[] = [group()]) {
    const calls: Call[] = []
    const groups = [...initial] as Array<ReturnType<typeof group>>

    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined})
        const path = url.replace(ENDPOINT, '')

        if (path === '/subscriptions') return json({value: [{subscriptionId: SUB}]})
        if (path.startsWith(`/subscriptions/${SUB}/resourcegroups?`)) return json({value: groups})

        const name = decodeURIComponent(path.split('/resourcegroups/')[1].split('?')[0])
        const index = groups.findIndex((item) => item.name.toLowerCase() === name.toLowerCase())
        if (method === 'PUT') {
            const saved = group(name, (JSON.parse(String(init?.body)) as {location: string}).location)
            groups.push(saved)
            return json(saved, 201)
        }
        if (method === 'DELETE') {
            if (index >= 0) groups.splice(index, 1)
            return new Response(null, {status: 200})
        }
        if (index < 0) return json({error: {code: 'ResourceGroupNotFound'}}, 404)
        return json(groups[index])
    }) as unknown as typeof fetch
    return calls
}

describe('AzureResourceGroupsAdapter list and get', () => {
    test('lists groups by name with their location and state', async () => {
        runtimeStub()
        const [resource] = await adapter().list()

        expect(resource.id).toBe('rg-app')
        expect(resource.name).toBe('rg-app')
        expect(resource.type).toBe('resource-group')
        expect(resource.region).toBe('eastus')
        expect(resource.status).toBe('Succeeded')
        expect(resource.metadata.provisioningState).toBe('Succeeded')
        expect(resource.metadata.resourceId).toBe(`/subscriptions/${SUB}/resourceGroups/rg-app`)
        expect(resource.metadata.tags).toEqual([{key: 'env', value: 'dev'}])
    })

    test('lists nothing when the runtime has no groups', async () => {
        runtimeStub([])
        expect(await adapter().list()).toEqual([])
    })

    test('filters by name', async () => {
        runtimeStub([group('alpha'), group('beta')])
        const resources = await adapter().list({search: 'BET'})
        expect(resources.map((resource) => resource.name)).toEqual(['beta'])
    })

    test('reads one group, and a missing one is null', async () => {
        runtimeStub()
        expect((await adapter().get('rg-app'))?.region).toBe('eastus')
        expect(await adapter().get('nope')).toBeNull()
    })
})

describe('AzureResourceGroupsAdapter create and delete', () => {
    test('creates through a PUT with the location and reads it back', async () => {
        const calls = runtimeStub([])
        const created = await adapter().create({values: {name: 'rg-new', location: 'westus'}})

        const put = calls.find((call) => call.method === 'PUT')
        expect(put?.url).toBe(`${ENDPOINT}/subscriptions/${SUB}/resourcegroups/rg-new?api-version=2021-04-01`)
        expect(put?.body).toEqual({location: 'westus'})
        expect(created.id).toBe('rg-new')
        expect(created.region).toBe('westus')
    })

    test('falls back to the console location when none is given', async () => {
        const original = process.env.FLOCI_AZURE_LOCATION
        process.env.FLOCI_AZURE_LOCATION = 'westeurope'
        try {
            const calls = runtimeStub([])
            await adapter().create({values: {name: 'rg-new'}})
            expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({location: 'westeurope'})
        } finally {
            if (original === undefined) delete process.env.FLOCI_AZURE_LOCATION
            else process.env.FLOCI_AZURE_LOCATION = original
        }
    })

    test('encodes a name with parentheses and periods', async () => {
        const calls = runtimeStub([])
        await adapter().create({values: {name: 'team.a(1)'}})
        expect(calls.find((call) => call.method === 'PUT')?.url).toContain('/resourcegroups/team.a(1)?')
    })

    test('refuses a name that is taken, in any case, and sends no PUT', async () => {
        const calls = runtimeStub([group('rg-app')])
        await expect(adapter().create({values: {name: 'RG-APP'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('lets only one of two concurrent creates of the same name through', async () => {
        const calls = runtimeStub([])
        const results = await Promise.allSettled([
            adapter().create({values: {name: 'rg-race', location: 'westus'}}),
            adapter().create({values: {name: 'RG-RACE', location: 'eastus'}}),
        ])

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
        const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
        expect(rejected.reason).toBeInstanceOf(ConflictError)
        expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
    })

    test('rejects an invalid name, location and a missing name', async () => {
        runtimeStub([])
        for (const name of ['ends.', 'has space', 'x'.repeat(91)]) {
            await expect(adapter().create({values: {name}})).rejects.toBeInstanceOf(ValidationError)
        }
        await expect(adapter().create({values: {name: 'rg-new', location: 'mars'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('deletes by name', async () => {
        const calls = runtimeStub()
        await adapter().delete('rg-app')

        const del = calls.find((call) => call.method === 'DELETE')
        expect(del?.url).toBe(`${ENDPOINT}/subscriptions/${SUB}/resourcegroups/rg-app?api-version=2021-04-01`)
        expect(await adapter().get('rg-app')).toBeNull()
    })
})

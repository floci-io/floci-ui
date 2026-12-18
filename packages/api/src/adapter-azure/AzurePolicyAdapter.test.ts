import {afterEach, describe, expect, test} from 'bun:test'
import {AzurePolicyAdapter} from './AzurePolicyAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const SUB = '00000000-0000-0000-0000-000000000001'
const AUTH = 'providers/Microsoft.Authorization'
const DEF_ID = `/subscriptions/${SUB}/${AUTH}/policyDefinitions/allowed-locations`
const ASSIGN_ID = `/subscriptions/${SUB}/resourceGroups/rg1/${AUTH}/policyAssignments/a1`
const RULE = {if: {field: 'location', notIn: ['eastus']}, then: {effect: 'deny'}}

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzurePolicyAdapter {
    return new AzurePolicyAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

interface Call {
    method: string
    url: string
    body?: {properties?: Record<string, unknown>}
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function definition(name = 'allowed-locations') {
    return {
        id: `/subscriptions/${SUB}/${AUTH}/policyDefinitions/${name}`,
        name,
        properties: {displayName: 'Allowed locations', policyType: 'Custom', mode: 'All', version: '1.0.0', policyRule: RULE},
        systemData: {createdAt: '2026-12-17T12:46:29Z'},
    }
}

function assignment() {
    return {
        id: ASSIGN_ID,
        name: 'a1',
        properties: {
            displayName: 'A1',
            policyDefinitionId: DEF_ID,
            scope: `/subscriptions/${SUB}/resourceGroups/rg1`,
            enforcementMode: 'DoNotEnforce',
            parameters: {allowed: {value: 'eastus'}},
        },
    }
}

/** Answers each request the way the runtime does, recording what was sent. */
function runtimeStub(opts: {definitions?: unknown[]; assignments?: unknown[]; taken?: boolean; status?: Record<string, number>} = {}) {
    const calls: Call[] = []
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined})
        const path = url.replace(ENDPOINT, '').split('?')[0]

        if (path === '/subscriptions') return json({value: [{subscriptionId: SUB}]})
        if (opts.status?.[method]) {
            return json({error: {code: 'InvalidDeletePolicyDefinitionRequest', message: 'in use'}}, opts.status[method])
        }
        if (path.endsWith('/policyDefinitions') && method === 'GET') return json({value: opts.definitions ?? []})
        if (path.endsWith('/policyAssignments') && method === 'GET') return json({value: opts.assignments ?? []})
        if (method === 'PUT') return json({}, 201)
        if (method === 'DELETE') return new Response(null, {status: 204})
        // A get after the put returns the created thing; a get before it returns what is taken.
        const created = calls.some((call) => call.method === 'PUT')
        if (path.includes('/policyAssignments/')) return created || opts.taken ? json(assignment()) : json({error: {code: 'PolicyAssignmentNotFound'}}, 404)
        return created || opts.taken ? json(definition(path.split('/').pop())) : json({error: {code: 'PolicyDefinitionNotFound'}}, 404)
    }) as unknown as typeof fetch
    return calls
}

describe('AzurePolicyAdapter', () => {
    test('lists custom definitions and assignments together, told apart by kind', async () => {
        const calls = runtimeStub({definitions: [definition()], assignments: [assignment()]})
        const resources = await adapter().list()

        expect(resources.map((resource) => [resource.name, resource.type])).toEqual([
            ['allowed-locations', 'definition'],
            ['a1', 'assignment'],
        ])
        expect(calls.find((call) => call.url.includes('/policyDefinitions?'))?.url).toContain('policyType%20eq%20\'Custom\'')
        expect(resources[1].metadata.scope).toBe(`/subscriptions/${SUB}/resourceGroups/rg1`)
        expect(resources[1].metadata.parameterValues).toEqual(['allowed: eastus'])
    })

    test('follows nextLink so later policies are listed, and refuses a loop', async () => {
        const body = (value: unknown[], nextLink?: string) => new Response(JSON.stringify({value, ...(nextLink ? {nextLink} : {})}))
        globalThis.fetch = (async (input: string) => {
            const url = String(input)
            if (url.endsWith('/subscriptions')) return body([{subscriptionId: SUB}])
            if (url.includes('/policyAssignments')) return body([])
            return url.includes('page=2')
                ? body([definition('second')])
                : body([definition()], `${ENDPOINT}/subscriptions/${SUB}/${AUTH}/policyDefinitions?api-version=2025-03-01&page=2`)
        }) as unknown as typeof fetch

        expect((await adapter().list()).map((resource) => resource.name)).toEqual(['allowed-locations', 'second'])

        globalThis.fetch = (async (input: string) =>
            String(input).endsWith('/subscriptions')
                ? body([{subscriptionId: SUB}])
                : String(input).includes('/policyAssignments')
                    ? body([])
                    : body([definition()], String(input))) as unknown as typeof fetch
        await expect(adapter().list()).rejects.toThrow('pagination loop')
    })

    test('is empty when the runtime has none', async () => {
        runtimeStub()
        expect(await adapter().list()).toEqual([])
    })

    test('the kind filter asks for one list only, and search matches the display name', async () => {
        const calls = runtimeStub({definitions: [definition()], assignments: [assignment()]})
        const onlyAssignments = await adapter().list({filters: {kind: 'assignment'}})

        expect(onlyAssignments.map((resource) => resource.name)).toEqual(['a1'])
        expect(calls.some((call) => call.url.includes('/policyDefinitions'))).toBe(false)

        runtimeStub({definitions: [definition()], assignments: [assignment()]})
        expect((await adapter().list({search: 'allowed loc'})).map((resource) => resource.name)).toEqual(['allowed-locations'])
    })

    test('inspect carries the policy rule of a definition', async () => {
        runtimeStub({definitions: [definition()], taken: true})
        const [resource] = await adapter().list()
        const inspected = await adapter().get(resource.id)

        expect(inspected?.metadata.policyRule).toEqual(RULE)
        expect(inspected?.metadata.mode).toBe('All')
    })

    test('get is null for a missing policy', async () => {
        runtimeStub()
        expect(await adapter().get(`definition|${encodeURIComponent(DEF_ID)}`)).toBeNull()
    })

    test('creates a definition at the subscription', async () => {
        const calls = runtimeStub()
        const created = await adapter().create({
            values: {kind: 'definition', name: 'allowed-locations', displayName: 'Allowed locations', mode: 'All', policyRule: JSON.stringify(RULE)},
        })

        const put = calls.find((call) => call.method === 'PUT')
        expect(put?.url).toBe(`${ENDPOINT}${DEF_ID}?api-version=2025-03-01`)
        expect(put?.body?.properties).toEqual({displayName: 'Allowed locations', mode: 'All', policyRule: RULE})
        expect(created.type).toBe('definition')
    })

    test('creates an assignment at a resource group, wrapping parameter values', async () => {
        const calls = runtimeStub()
        const created = await adapter().create({
            values: {
                kind: 'assignment',
                name: 'a1',
                definition: 'allowed-locations',
                resourceGroup: 'rg1',
                enforcementMode: 'DoNotEnforce',
                parameters: '{"allowed": "eastus"}',
            },
        })

        const put = calls.find((call) => call.method === 'PUT')
        expect(put?.url).toBe(`${ENDPOINT}${ASSIGN_ID}?api-version=2025-03-01`)
        expect(put?.body?.properties).toEqual({
            policyDefinitionId: DEF_ID,
            enforcementMode: 'DoNotEnforce',
            parameters: {allowed: {value: 'eastus'}},
        })
        expect(created.type).toBe('assignment')
    })

    test('an assignment may name its definition by full id', async () => {
        const calls = runtimeStub()
        await adapter().create({values: {kind: 'assignment', name: 'a1', definition: DEF_ID}})

        expect(calls.find((call) => call.method === 'PUT')?.body?.properties?.policyDefinitionId).toBe(DEF_ID)
    })

    test('refuses a taken name instead of updating it', async () => {
        const calls = runtimeStub({taken: true})
        await expect(adapter().create({
            values: {kind: 'definition', name: 'allowed-locations', policyRule: JSON.stringify(RULE)},
        })).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('rejects invalid input before calling the runtime', async () => {
        const calls = runtimeStub()
        const create = (values: Record<string, unknown>) => adapter().create({values})

        await expect(create({kind: 'other', name: 'x'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'definition', name: 'bad name!', policyRule: '{}'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'definition', name: 'x'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'definition', name: 'x', policyRule: '{nope'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'assignment', name: 'x'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'assignment', name: 'x', definition: 'd', enforcementMode: 'Maybe'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'assignment', name: 'x', definition: 'd', parameters: '[1]'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({kind: 'assignment', name: 'x', definition: 'd', resourceGroup: 'a/b'})).rejects.toBeInstanceOf(ValidationError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('concurrent creates of one name make one request', async () => {
        const calls = runtimeStub()
        const values = {kind: 'definition', name: 'allowed-locations', policyRule: JSON.stringify(RULE)}
        const results = await Promise.allSettled([adapter().create({values}), adapter().create({values})])

        expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    })

    test('deletes through the resource id', async () => {
        const calls = runtimeStub()
        await adapter().delete(`assignment|${encodeURIComponent(ASSIGN_ID)}`)

        expect(calls.find((call) => call.method === 'DELETE')?.url).toBe(`${ENDPOINT}${ASSIGN_ID}?api-version=2025-03-01`)
    })

    test('a definition an assignment uses cannot be deleted, and says why', async () => {
        runtimeStub({status: {DELETE: 400}})
        await expect(adapter().delete(`definition|${encodeURIComponent(DEF_ID)}`)).rejects.toBeInstanceOf(ValidationError)
    })

    test('an id cannot address another path', async () => {
        const calls = runtimeStub()
        const bad = [
            'definition|%2Fsubscriptions%2Fother%2Fproviders%2FMicrosoft.Authorization%2FpolicyDefinitions%2Fx',
            `definition|${encodeURIComponent(`/subscriptions/${SUB}/resourceGroups/rg/${AUTH}/policyDefinitions/x`)}`,
            `assignment|${encodeURIComponent(`/subscriptions/${SUB}/${AUTH}/policyAssignments/../../x`)}`,
            `definition|${encodeURIComponent(ASSIGN_ID)}`,
            'nope|x',
            'definition|%E0%A4%A',
        ]
        for (const id of bad) {
            await expect(adapter().get(id)).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter().delete(id)).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    })
})

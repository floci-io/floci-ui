import {afterEach, describe, expect, test} from 'bun:test'
import {AzureAuthorizationAdapter} from './AzureAuthorizationAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, NotSupportedError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const SUB = '00000000-0000-0000-0000-000000000001'
const AUTH = 'providers/Microsoft.Authorization'
const READER = 'acdd72a7-3385-48ef-bd42-f606fba81ae7'
const PRINCIPAL = '22222222-2222-2222-2222-222222222222'
const ASSIGN = '11111111-1111-1111-1111-111111111111'
const DEF_ID = `/subscriptions/${SUB}/${AUTH}/roleDefinitions/${READER}`
const ASSIGN_ID = `/subscriptions/${SUB}/${AUTH}/roleAssignments/${ASSIGN}`
const ROLE_OPTION = `roleDefinition|${encodeURIComponent(DEF_ID)}`

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzureAuthorizationAdapter {
    return new AzureAuthorizationAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

interface Call {
    method: string
    url: string
    body?: {properties?: Record<string, unknown>}
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function definition() {
    return {
        id: DEF_ID,
        name: READER,
        properties: {
            roleName: 'Reader',
            type: 'BuiltInRole',
            description: 'View all resources.',
            assignableScopes: ['/'],
            permissions: [{actions: ['*/read'], notActions: [], dataActions: [], notDataActions: []}],
            createdOn: null,
        },
    }
}

function assignment(scope = `/subscriptions/${SUB}`, name = ASSIGN) {
    return {
        id: `${scope}/${AUTH}/roleAssignments/${name}`,
        name,
        properties: {
            roleDefinitionId: DEF_ID,
            principalId: PRINCIPAL,
            principalType: 'ServicePrincipal',
            scope,
            condition: null,
            createdOn: '2026-12-23T14:26:55Z',
        },
    }
}

/** Answers each request the way the runtime does, recording what was sent. */
function runtimeStub(opts: {assignments?: unknown[]; taken?: boolean; status?: Record<string, number>} = {}) {
    const calls: Call[] = []
    let created = false
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined})
        const path = url.replace(ENDPOINT, '').split('?')[0]

        if (path === '/subscriptions') return json({value: [{subscriptionId: SUB}]})
        if (opts.status?.[method]) return json({error: {code: 'RoleAssignmentExists', message: 'exists'}}, opts.status[method])
        if (path.endsWith('/roleDefinitions') && method === 'GET') return json({value: [definition()]})
        if (path.endsWith('/roleAssignments') && method === 'GET') return json({value: opts.assignments ?? []})
        if (method === 'PUT') {
            created = true
            return json({}, 201)
        }
        if (method === 'DELETE') return new Response(null, {status: 204})
        if (path.includes('/roleDefinitions/')) return json(definition())
        if (opts.taken || created) return json(assignment(path.replace(`/${AUTH}/roleAssignments/${path.split('/').pop()}`, ''), path.split('/').pop()))
        return json({error: {code: 'RoleAssignmentNotFound', message: 'missing'}}, 404)
    }) as unknown as typeof fetch
    return calls
}

describe('AzureAuthorizationAdapter', () => {
    test('lists assignments with the role name, then definitions by name', async () => {
        runtimeStub({assignments: [assignment()]})
        const rows = await adapter().list()

        expect(rows.map((row) => row.type)).toEqual(['roleAssignment', 'roleDefinition'])
        expect(rows[0].metadata).toMatchObject({roleName: 'Reader', principalId: PRINCIPAL, principalType: 'ServicePrincipal'})
        expect(rows[1].name).toBe('Reader')
    })

    test('names the role even when only assignments are listed', async () => {
        runtimeStub({assignments: [assignment()]})
        const rows = await adapter().list({filters: {kind: 'roleAssignment'}})
        expect(rows[0].metadata.roleName).toBe('Reader')
    })

    test('marks definitions as not deletable and assignments as deletable', async () => {
        runtimeStub({assignments: [assignment()]})
        const rows = await adapter().list()
        expect(rows.find((row) => row.type === 'roleDefinition')?.unavailableActions?.delete).toBeTruthy()
        expect(rows.find((row) => row.type === 'roleAssignment')?.unavailableActions).toBeUndefined()
    })

    test('an empty account lists only the built-in definitions', async () => {
        runtimeStub()
        const rows = await adapter().list({filters: {kind: 'roleAssignment'}})
        expect(rows).toEqual([])
    })

    test('the kind filter skips the other request', async () => {
        const calls = runtimeStub({assignments: [assignment()]})
        const rows = await adapter().list({filters: {kind: 'roleDefinition'}})

        expect(rows.every((row) => row.type === 'roleDefinition')).toBe(true)
        expect(calls.some((call) => call.url.includes('/roleAssignments'))).toBe(false)
    })

    test('search matches the role name and the principal', async () => {
        runtimeStub({assignments: [assignment()]})
        expect((await adapter().list({search: PRINCIPAL, filters: {kind: 'roleAssignment'}})).length).toBe(1)
        expect((await adapter().list({search: 'nope', filters: {kind: 'roleAssignment'}})).length).toBe(0)
    })

    test('inspects a definition with its flattened permissions', async () => {
        runtimeStub()
        const row = await adapter().get(ROLE_OPTION)
        expect(row?.metadata).toMatchObject({roleName: 'Reader', actions: ['*/read'], assignableScopes: ['/']})
    })

    test('returns null for a missing assignment', async () => {
        runtimeStub()
        expect(await adapter().get(`roleAssignment|${encodeURIComponent(ASSIGN_ID)}`)).toBeNull()
    })

    test('creates an assignment at the subscription from the picked role', async () => {
        const calls = runtimeStub()
        const row = await adapter().create({values: {role: ROLE_OPTION, principalId: PRINCIPAL, principalType: 'ServicePrincipal', name: ASSIGN}})

        const put = calls.find((call) => call.method === 'PUT')!
        expect(put.url).toContain(`/subscriptions/${SUB}/${AUTH}/roleAssignments/${ASSIGN}?api-version=2022-04-01`)
        expect(put.body?.properties).toEqual({roleDefinitionId: DEF_ID, principalId: PRINCIPAL, principalType: 'ServicePrincipal'})
        expect(row.type).toBe('roleAssignment')
    })

    test('creates at a resource group and generates a name', async () => {
        const calls = runtimeStub()
        await adapter().create({values: {role: ROLE_OPTION, principalId: PRINCIPAL, resourceGroup: 'rg1'}})

        const put = calls.find((call) => call.method === 'PUT')!
        expect(put.url).toMatch(/\/resourceGroups\/rg1\/providers\/Microsoft\.Authorization\/roleAssignments\/[0-9a-f-]{36}\?/)
        expect(put.body?.properties).not.toHaveProperty('principalType')
    })

    test('refuses a taken name without sending the PUT', async () => {
        const calls = runtimeStub({taken: true})
        await expect(adapter().create({values: {role: ROLE_OPTION, principalId: PRINCIPAL, name: ASSIGN}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('a duplicate under a second name is the runtime 409', async () => {
        runtimeStub({status: {PUT: 409}})
        await expect(adapter().create({values: {role: ROLE_OPTION, principalId: PRINCIPAL}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('validates the principal, the role and the principal type', async () => {
        runtimeStub()
        const a = adapter()
        await expect(a.create({values: {role: ROLE_OPTION, principalId: 'nope'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(a.create({values: {principalId: PRINCIPAL}})).rejects.toBeInstanceOf(ValidationError)
        await expect(a.create({values: {role: ROLE_OPTION, principalId: PRINCIPAL, principalType: 'Robot'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(a.create({values: {role: `roleAssignment|${encodeURIComponent(ASSIGN_ID)}`, principalId: PRINCIPAL}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('deletes an assignment and refuses a definition', async () => {
        const calls = runtimeStub()
        await adapter().delete(`roleAssignment|${encodeURIComponent(ASSIGN_ID)}`)
        expect(calls.some((call) => call.method === 'DELETE' && call.url.includes(`/roleAssignments/${ASSIGN}`))).toBe(true)

        await expect(adapter().delete(ROLE_OPTION)).rejects.toBeInstanceOf(NotSupportedError)
    })

    test('an id outside the subscription or the Authorization path is refused', async () => {
        runtimeStub()
        const a = adapter()
        await expect(a.get(`roleAssignment|${encodeURIComponent('/subscriptions/other/providers/Microsoft.Authorization/roleAssignments/' + ASSIGN)}`)).rejects.toBeInstanceOf(ValidationError)
        await expect(a.get(`roleAssignment|${encodeURIComponent(`/subscriptions/${SUB}/providers/Microsoft.Compute/virtualMachines/x`)}`)).rejects.toBeInstanceOf(ValidationError)
        await expect(a.get('nope')).rejects.toBeInstanceOf(ValidationError)
    })
})

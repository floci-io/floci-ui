import {afterEach, describe, expect, test} from 'bun:test'
import {AzureManagementGroupsAdapter} from './AzureManagementGroupsAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const ROOT = '00000000-0000-0000-0000-000000000002'
const SUB = '00000000-0000-0000-0000-000000000001'
const BASE = '/providers/Microsoft.Management/managementGroups'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzureManagementGroupsAdapter {
    return new AzureManagementGroupsAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

interface Call {
    method: string
    url: string
    body?: {properties?: {displayName?: string; details?: {parent?: {id?: string}}}}
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function group(name: string, displayName = name, extra: Record<string, unknown> = {}) {
    return {
        id: `${BASE}/${name}`,
        type: 'Microsoft.Management/managementGroups',
        name,
        properties: {tenantId: ROOT, displayName, ...extra},
    }
}

/** Routes each request to what the runtime answers for it, recording what was sent. */
function runtimeStub(initial: ReturnType<typeof group>[] = [group(ROOT, 'Tenant Root Group')]) {
    const calls: Call[] = []
    const groups = [...initial]

    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined})
        const path = url.replace(ENDPOINT, '')

        if (path.startsWith(`${BASE}?`)) return json({value: groups, '@nextLink': null})

        const name = decodeURIComponent(path.slice(BASE.length + 1).split('?')[0])
        const index = groups.findIndex((item) => item.name === name)
        if (method === 'PUT') {
            const body = JSON.parse(String(init?.body)) as Call['body']
            const parentName = body?.properties?.details?.parent?.id?.split('/').pop() ?? ROOT
            groups.push(group(name, body?.properties?.displayName, {
                details: {parent: {name: parentName, displayName: parentName, id: `${BASE}/${parentName}`}},
            }))
            return json(groups[groups.length - 1])
        }
        if (method === 'DELETE') {
            if (index >= 0) groups.splice(index, 1)
            return new Response(null, {status: 204})
        }
        if (index < 0) return json({error: {code: 'NotFound', message: `Management group '${name}' could not be found.`}}, 404)
        return json(groups[index])
    }) as unknown as typeof fetch
    return calls
}

describe('AzureManagementGroupsAdapter list and get', () => {
    test('lists the tenant root group with its display name and tenant', async () => {
        runtimeStub()
        const [resource] = await adapter().list()

        expect(resource.id).toBe(ROOT)
        expect(resource.service).toBe('organizations')
        expect(resource.metadata.displayName).toBe('Tenant Root Group')
        expect(resource.metadata.tenantId).toBe(ROOT)
        expect(resource.createdAt).toBeNull()
        expect(resource.metadata.childGroups).toBeUndefined()
    })

    test('filters the list by name or display name', async () => {
        runtimeStub([group(ROOT, 'Tenant Root Group'), group('platform', 'Platform'), group('corp', 'Corporate')])

        expect((await adapter().list({search: 'PLAT'})).map((item) => item.name)).toEqual(['platform'])
        expect((await adapter().list({search: 'corporate'})).map((item) => item.name)).toEqual(['corp'])
    })

    test('inspect separates child groups from subscriptions and names the parent', async () => {
        const calls = runtimeStub([
            group('corp', 'Corp', {
                details: {parent: {name: 'platform', displayName: 'Platform', id: `${BASE}/platform`}},
                children: [
                    {type: 'Microsoft.Management/managementGroups', id: `${BASE}/web`, name: 'web', displayName: 'Web'},
                    {type: '/subscriptions', id: `/subscriptions/${SUB}`, name: SUB, displayName: 'floci-az local'},
                ],
            }),
        ])
        const resource = await adapter().get('corp')

        expect(calls[0].url).toContain('$expand=children')
        expect(resource?.metadata.parentId).toBe('platform')
        expect(resource?.metadata.parentDisplayName).toBe('Platform')
        expect(resource?.metadata.childGroups).toEqual(['Web (web)'])
        expect(resource?.metadata.subscriptions).toEqual([`floci-az local (${SUB})`])
    })

    test('returns null for a group that is not there', async () => {
        runtimeStub()
        expect(await adapter().get('ghost')).toBeNull()
    })
})

describe('AzureManagementGroupsAdapter list paging and the root', () => {
    test('follows the next link so later groups are listed', async () => {
        const urls: string[] = []
        globalThis.fetch = (async (input: string) => {
            const url = String(input)
            urls.push(url)
            return url.includes('page=2')
                ? json({value: [group('later')]})
                : json({value: [group(ROOT, 'Tenant Root Group')], '@nextLink': `${ENDPOINT}${BASE}?api-version=2023-04-01&page=2`})
        }) as unknown as typeof fetch

        const names = (await adapter().list()).map((item) => item.name)

        expect(names).toEqual([ROOT, 'later'])
        expect(urls).toHaveLength(2)
    })

    test('stops on a next link that points back at a page already read', async () => {
        globalThis.fetch = (async () =>
            json({value: [group('a')], '@nextLink': `${ENDPOINT}${BASE}?api-version=2023-04-01`})) as unknown as typeof fetch

        await expect(adapter().list()).rejects.toThrow('pagination loop')
    })

    test('the tenant root group has no delete, and another group does', async () => {
        runtimeStub([group(ROOT, 'Tenant Root Group'), group('corp')])

        const items = await adapter().list()

        expect(items.find((item) => item.name === ROOT)?.unavailableActions?.delete).toBeTruthy()
        expect(items.find((item) => item.name === 'corp')?.unavailableActions).toBeUndefined()
    })
})

describe('AzureManagementGroupsAdapter create and delete', () => {
    test('creates a group under a parent and reads it back', async () => {
        const calls = runtimeStub()
        const created = await adapter().create({values: {name: 'corp', displayName: 'Corp', parent: 'platform'}})

        const put = calls.find((call) => call.method === 'PUT')
        expect(put?.url).toBe(`${ENDPOINT}${BASE}/corp?api-version=2023-04-01`)
        expect(put?.body?.properties?.displayName).toBe('Corp')
        expect(put?.body?.properties?.details?.parent?.id).toBe(`${BASE}/platform`)
        expect(created.id).toBe('corp')
        expect(created.metadata.parentId).toBe('platform')
    })

    test('omits the parent when none is given, so the runtime places it under the root', async () => {
        const calls = runtimeStub()
        await adapter().create({values: {name: 'platform'}})

        const put = calls.find((call) => call.method === 'PUT')
        expect(put?.body?.properties?.displayName).toBe('platform')
        expect(put?.body?.properties?.details).toBeUndefined()
    })

    test('refuses a name that is taken instead of re-parenting the group', async () => {
        const calls = runtimeStub([group(ROOT, 'Tenant Root Group'), group('corp')])

        await expect(adapter().create({values: {name: 'corp'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('rejects a name the runtime would reject, and a missing one', async () => {
        const calls = runtimeStub()

        await expect(adapter().create({values: {name: 'bad name'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {name: '.'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {name: '..'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: {}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('two creates of one name at once yield one group and one conflict', async () => {
        const calls = runtimeStub()
        const results = await Promise.allSettled([
            adapter().create({values: {name: 'corp'}}),
            adapter().create({values: {name: 'corp'}}),
        ])

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
        expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
    })

    test('deletes by name and leaves a missing group alone', async () => {
        const calls = runtimeStub([group(ROOT, 'Tenant Root Group'), group('corp')])
        await adapter().delete('corp')
        await adapter().delete('ghost')

        const deletes = calls.filter((call) => call.method === 'DELETE')
        expect(deletes[0].url).toBe(`${ENDPOINT}${BASE}/corp?api-version=2023-04-01`)
        expect(deletes).toHaveLength(2)
    })

    test('surfaces the runtime refusal of a group that still has children as a conflict', async () => {
        globalThis.fetch = (async () =>
            json({error: {code: 'Conflict', message: "The management group 'platform' has children"}}, 409)) as unknown as typeof fetch

        await expect(adapter().delete('platform')).rejects.toBeInstanceOf(ConflictError)
    })
})

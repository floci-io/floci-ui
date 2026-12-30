import {afterEach, describe, expect, test} from 'bun:test'
import {AzureWebAppsAdapter} from './AzureWebAppsAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, NotFoundError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const SUB = '00000000-0000-0000-0000-000000000001'
const PLAN_ID = `/subscriptions/${SUB}/resourceGroups/rg-web/providers/Microsoft.Web/serverfarms/plan1`

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzureWebAppsAdapter {
    return new AzureWebAppsAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

interface Call {
    method: string
    url: string
    host?: string
    body?: unknown
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function site(name = 'shop', overrides: Record<string, unknown> = {}) {
    return {
        id: `/subscriptions/${SUB}/resourceGroups/rg-web/providers/Microsoft.Web/sites/${name}`,
        name,
        type: 'Microsoft.Web/sites',
        location: 'eastus',
        kind: 'app,linux,container',
        properties: {
            serverFarmId: PLAN_ID,
            state: 'Running',
            enabled: true,
            defaultHostName: `${name}.azurewebsites.net`,
            hostNames: [`${name}.azurewebsites.net`],
            siteConfig: {linuxFxVersion: 'DOCKER|nginx:1.27', appCommandLine: ''},
        },
        ...overrides,
    }
}

interface Routes {
    sites?: unknown[]
    site?: unknown | null
    settings?: Record<string, unknown>
    slots?: unknown[]
    plan?: unknown | null
    groups?: string[]
    host?: () => Response | Promise<Response>
}

/** One handler for every request the adapter makes, recording each. */
function mockRuntime(routes: Routes = {}): Call[] {
    const calls: Call[] = []
    let put = false
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        const headers = new Headers(init?.headers)
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        calls.push({method, url, host: headers.get('host') ?? undefined, body})

        const path = url.replace(ENDPOINT, '')
        if (path === '/') return routes.host ? routes.host() : new Response('ok')
        if (path === '/subscriptions') return json({value: [{subscriptionId: SUB}]})
        if (path.includes('/resourceGroups?')) {
            return json({value: (routes.groups ?? ['rg-web']).map((name) => ({name}))})
        }
        if (path.includes('/Microsoft.Web/sites?')) return json({value: routes.sites ?? []})
        if (path.includes('/config/appsettings/list')) return json({properties: routes.settings ?? {}})
        if (path.includes('/slots?')) return json({value: routes.slots ?? []})
        if (path.includes('/serverfarms/')) {
            return routes.plan === null ? new Response('', {status: 404}) : json(routes.plan ?? {id: PLAN_ID, name: 'plan1'})
        }
        if (path.includes('/Microsoft.Web/sites/')) {
            if (method === 'DELETE') return json({})
            if (method === 'PUT') {
                put = true
                return json(site())
            }
            // A site that is absent until it is created reads back once the PUT has happened.
            return routes.site === null && !put ? new Response('', {status: 404}) : json(routes.site ?? site())
        }
        throw new Error(`unexpected request ${method} ${url}`)
    }) as typeof fetch
    return calls
}

describe('AzureWebAppsAdapter list', () => {
    test('lists web apps with their plan, state and default hostname', async () => {
        mockRuntime({sites: [site('shop'), site('blog')]})

        const resources = await adapter().list()

        expect(resources.map((r) => r.name)).toEqual(['shop', 'blog'])
        expect(resources[0]).toMatchObject({
            id: 'rg-web/shop',
            service: 'webapps',
            type: 'web-app',
            status: 'Running',
            region: 'eastus',
            createdAt: null,
            metadata: {plan: 'plan1', defaultHostName: 'shop.azurewebsites.net', image: 'nginx:1.27', resourceGroup: 'rg-web'},
        })
    })

    test('leaves Function Apps to the Serverless row', async () => {
        mockRuntime({sites: [site('shop'), site('fn', {kind: 'functionapp,linux'})]})

        expect((await adapter().list()).map((r) => r.name)).toEqual(['shop'])
    })

    test('lists nothing when the runtime has no sites', async () => {
        mockRuntime({sites: []})

        expect(await adapter().list()).toEqual([])
    })

    test('filters by search on the name', async () => {
        mockRuntime({sites: [site('shop'), site('blog')]})

        expect((await adapter().list({search: 'BLO'})).map((r) => r.name)).toEqual(['blog'])
    })

    test('does not request any site host', async () => {
        const calls = mockRuntime({sites: [site('shop')]})

        await adapter().list()

        expect(calls.some((call) => call.host)).toBe(false)
    })

    test('a site without a plan has a null plan', async () => {
        mockRuntime({sites: [site('shop', {properties: {state: 'Running', defaultHostName: 'shop.azurewebsites.net'}})]})

        expect((await adapter().list())[0].metadata.plan).toBeNull()
    })
})

describe('AzureWebAppsAdapter get', () => {
    test('inspecting a web app returns its slots and setting names', async () => {
        mockRuntime({
            settings: {WEBSITES_PORT: '5678', API_KEY: 'hunter2'},
            slots: [{name: 'shop/staging', properties: {state: 'Running', defaultHostName: 'shop-staging.azurewebsites.net', siteConfig: {linuxFxVersion: 'DOCKER|nginx:1.27'}}}],
        })

        const resource = await adapter().get('rg-web/shop')

        expect(resource?.metadata.appSettingNames).toEqual(['API_KEY', 'WEBSITES_PORT'])
        expect(resource?.metadata.slots).toEqual([
            {name: 'staging', state: 'Running', defaultHostName: 'shop-staging.azurewebsites.net', linuxFxVersion: 'DOCKER|nginx:1.27'},
        ])
    })

    test('never returns an app setting value', async () => {
        mockRuntime({settings: {API_KEY: 'hunter2'}})

        const resource = await adapter().get('rg-web/shop')

        expect(JSON.stringify(resource)).not.toContain('hunter2')
    })

    test('reports a site that answers its host as serving', async () => {
        mockRuntime({host: () => new Response('hello')})

        const resource = await adapter().get('rg-web/shop')

        expect(resource?.metadata.hostStatus).toBe('serving')
        expect(resource?.metadata.hostStatusMessage).toBeNull()
    })

    test('explains mocked mode instead of reporting an error', async () => {
        mockRuntime({
            host: () => new Response('<h1>503</h1><p>App Service is in mocked mode; set floci-az.services.app-service.mocked=false</p>', {status: 503}),
        })

        const resource = await adapter().get('rg-web/shop')

        expect(resource?.metadata.hostStatus).toBe('mocked')
        expect(String(resource?.metadata.hostStatusMessage)).toContain('FLOCI_AZ_SERVICES_APP_SERVICE_MOCKED=false')
    })

    test('a 503 that is not mocked mode is reported as unavailable', async () => {
        mockRuntime({host: () => new Response('container did not start', {status: 503})})

        expect((await adapter().get('rg-web/shop'))?.metadata.hostStatus).toBe('unavailable')
    })

    test('a host that does not answer in time is reported as starting', async () => {
        mockRuntime({
            host: () => {
                throw new DOMException('timed out', 'TimeoutError')
            },
        })

        expect((await adapter().get('rg-web/shop'))?.metadata.hostStatus).toBe('starting')
    })

    test('probes the site host through the runtime endpoint', async () => {
        const calls = mockRuntime()

        await adapter().get('rg-web/shop')

        expect(calls.find((call) => call.url === `${ENDPOINT}/`)?.host).toBe('shop.azurewebsites.net')
    })

    test('does not probe a disabled site', async () => {
        const calls = mockRuntime({site: site('shop', {properties: {state: 'Stopped', enabled: false, defaultHostName: 'shop.azurewebsites.net'}})})

        const resource = await adapter().get('rg-web/shop')

        expect(resource?.metadata.hostStatus).toBe('not-probed')
        expect(calls.some((call) => call.host)).toBe(false)
    })

    test('returns null for a missing site and for a Function App', async () => {
        mockRuntime({site: null})
        expect(await adapter().get('rg-web/gone')).toBeNull()

        mockRuntime({site: site('fn', {kind: 'functionapp,linux'})})
        expect(await adapter().get('rg-web/fn')).toBeNull()
    })

    test('rejects an id without a resource group', async () => {
        mockRuntime()

        await expect(adapter().get('shop')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().get('a/b/c')).rejects.toBeInstanceOf(ValidationError)
    })
})

describe('AzureWebAppsAdapter create', () => {
    function created(name: string, extra: Record<string, unknown> = {}) {
        return {name, resourceGroup: 'rg-web', image: 'nginx:1.27', ...extra}
    }

    function putBody(calls: Call[]): unknown {
        return calls.find((call) => call.method === 'PUT')?.body
    }

    test('creates a container web app in an existing resource group', async () => {
        const calls = mockRuntime({site: null})

        await adapter().create({values: created('shop', {port: '5678', plan: 'plan1'})})

        expect(putBody(calls)).toEqual({
            location: 'eastus',
            kind: 'app,linux,container',
            properties: {
                serverFarmId: PLAN_ID,
                siteConfig: {linuxFxVersion: 'DOCKER|nginx:1.27', appSettings: [{name: 'WEBSITES_PORT', value: '5678'}]},
            },
        })
        expect(calls.find((call) => call.method === 'PUT')?.url).toContain('/resourceGroups/rg-web/providers/Microsoft.Web/sites/shop?')
    })

    test('sends no plan and no port when they are not given', async () => {
        const calls = mockRuntime({site: null})

        await adapter().create({values: created('shop')})

        expect(putBody(calls)).toEqual({
            location: 'eastus',
            kind: 'app,linux,container',
            properties: {siteConfig: {linuxFxVersion: 'DOCKER|nginx:1.27'}},
        })
    })

    test('refuses a name that already exists instead of letting the runtime replace it', async () => {
        const calls = mockRuntime({site: site('shop')})

        await expect(adapter().create({values: created('shop')})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    })

    test('rejects a resource group that does not exist', async () => {
        mockRuntime({groups: ['other']})

        await expect(adapter().create({values: created('shop')})).rejects.toThrow(/resource group rg-web does not exist/)
    })

    test('rejects a plan that does not exist', async () => {
        mockRuntime({site: null, plan: null})

        await expect(adapter().create({values: created('shop', {plan: 'nope'})})).rejects.toThrow(/plan nope does not exist/)
    })

    test('rejects invalid names, ports and locations', async () => {
        mockRuntime({site: null})

        for (const name of ['a', '-shop', 'shop-', 'sh_op', 'a'.repeat(61)]) {
            await expect(adapter().create({values: created(name)})).rejects.toBeInstanceOf(ValidationError)
        }
        await expect(adapter().create({values: created('shop', {port: '70000'})})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter().create({values: created('shop', {location: 'mars'})})).rejects.toBeInstanceOf(ValidationError)
    })

    test('requires an image and a resource group', async () => {
        mockRuntime({site: null})

        await expect(adapter().create({values: {name: 'shop', resourceGroup: 'rg-web'}})).rejects.toThrow(/image is required/)
        await expect(adapter().create({values: {name: 'shop', image: 'nginx'}})).rejects.toThrow(/resourceGroup is required/)
    })
})

describe('AzureWebAppsAdapter delete', () => {
    test('deletes a web app by resource group and name', async () => {
        const calls = mockRuntime()

        await adapter().delete('rg-web/shop')

        const call = calls.find((c) => c.method === 'DELETE')
        expect(call?.url).toContain('/resourceGroups/rg-web/providers/Microsoft.Web/sites/shop?')
    })

    test('refuses to delete a Function App through the web apps row', async () => {
        const calls = mockRuntime({site: site('fn', {kind: 'functionapp,linux'})})

        await expect(adapter().delete('rg-web/fn')).rejects.toBeInstanceOf(NotFoundError)
        expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    })

    test('leaves a site that is already gone alone', async () => {
        const calls = mockRuntime({site: null})

        await adapter().delete('rg-web/gone')

        expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    })
})

describe('AzureWebAppsAdapter concurrent creates', () => {
    test('two creates of one name cannot both pass the existence check', async () => {
        const store = new Set<string>()
        let puts = 0
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = String(input).replace(ENDPOINT, '')
            const method = init?.method ?? 'GET'
            if (path === '/subscriptions') return json({value: [{subscriptionId: SUB}]})
            if (path.includes('/resourceGroups?')) return json({value: [{name: 'rg-web'}]})
            if (path.includes('/config/appsettings/list')) return json({properties: {}})
            if (path.includes('/slots?')) return json({value: []})
            if (path === '/') return new Response('ok')
            if (path.includes('/Microsoft.Web/sites/shop')) {
                await new Promise((resolve) => setTimeout(resolve, 5))
                if (method === 'PUT') {
                    puts += 1
                    store.add('shop')
                    return json(site())
                }
                return store.has('shop') ? json(site()) : new Response('', {status: 404})
            }
            throw new Error(`unexpected request ${method} ${path}`)
        }) as typeof fetch

        const values = {name: 'shop', resourceGroup: 'rg-web', image: 'nginx'}
        const results = await Promise.allSettled([adapter().create({values}), adapter().create({values})])

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError)
        expect(puts).toBe(1)
    })
})

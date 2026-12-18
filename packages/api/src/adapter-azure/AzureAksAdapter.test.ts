import {afterEach, describe, expect, test} from 'bun:test'
import {AzureAksAdapter} from './AzureAksAdapter'
import {AzureRestRuntimeClient} from '../azure'
import {ConflictError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'
const SUB = '00000000-0000-0000-0000-000000000001'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): AzureAksAdapter {
    return new AzureAksAdapter(new AzureRestRuntimeClient(ENDPOINT, 'devstoreaccount1'))
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
    const calls: Array<{url: string; init?: RequestInit}> = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
        calls.push({url: String(url), init})
        return handler(String(url), init)
    }) as unknown as typeof fetch
    return calls
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status})
}

function cluster(name: string, rg = 'rg-app', provisioningState = 'Succeeded') {
    return {
        id: `/subscriptions/${SUB}/resourceGroups/${rg}/providers/Microsoft.ContainerService/managedClusters/${name}`,
        name,
        type: 'Microsoft.ContainerService/managedClusters',
        location: 'eastus',
        properties: {
            provisioningState,
            kubernetesVersion: '1.29.0',
            currentKubernetesVersion: '1.29.0',
            dnsPrefix: `${name}dns`,
            fqdn: `${name}dns.hcp.eastus.azmk8s.io`,
            enableRBAC: true,
            nodeResourceGroup: `MC_${rg}_${name}_eastus`,
            agentPoolProfiles: [
                {name: 'nodepool1', count: 2, vmSize: 'Standard_D2s_v3', osType: 'Linux', mode: 'System'},
            ],
        },
    }
}

function runtimeStub(clusters: unknown[] = [cluster('prod')]) {
    return stubFetch((url) => {
        if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
        if (url.includes('/managedClusters/')) return json(clusters[0] ?? {})
        return json({value: clusters})
    })
}

describe('AzureAksAdapter', () => {
    test('identifies itself as the Azure k8s adapter', () => {
        const a = adapter()

        expect(a.cloud).toBe('azure')
        expect(a.service).toBe('k8s')
        expect(a.schema().displayName).toBe('Azure AKS')
    })

    test('lists clusters and maps the ARM shape onto the shared columns', async () => {
        runtimeStub()
        const [resource] = await adapter().list()

        expect(resource).toMatchObject({
            // Same addressing as Azure VMs: ARM cannot reach a cluster without its
            // resource group, and the generic route passes one id.
            id: 'rg-app/prod',
            name: 'prod',
            cloud: 'azure',
            service: 'k8s',
            type: 'cluster',
            region: 'eastus',
            status: 'Succeeded',
            version: '1.29.0',
        })
        expect(resource?.metadata).toMatchObject({
            resourceGroup: 'rg-app',
            fqdn: 'proddns.hcp.eastus.azmk8s.io',
            nodeResourceGroup: 'MC_rg-app_prod_eastus',
            enableRBAC: true,
            nodeCount: 2,
        })
    })

    test('reports a failed provisioning state rather than hiding it', async () => {
        // The local runtime never actually provisions a cluster: every create
        // settles at Failed. Showing that is the whole point of the column.
        runtimeStub([cluster('broken', 'rg-app', 'Failed')])
        const [resource] = await adapter().list()

        expect(resource?.status).toBe('Failed')
    })

    test('summarises the agent pools', async () => {
        runtimeStub()
        const [resource] = await adapter().list()

        expect(resource?.metadata.agentPools).toEqual([
            {name: 'nodepool1', count: 2, vmSize: 'Standard_D2s_v3', osType: 'Linux', mode: 'System'},
        ])
    })

    test('filters the list by search term', async () => {
        runtimeStub([cluster('prod'), cluster('staging')])
        const a = adapter()

        await expect(a.list({search: 'prod'})).resolves.toHaveLength(1)
        await expect(a.list({search: 'nope'})).resolves.toHaveLength(0)
    })

    test('inspects a cluster addressed by resource group and name', async () => {
        const calls = runtimeStub()
        const resource = await adapter().get('rg-app/prod')

        const call = calls.find((c) => c.url.includes('/managedClusters/prod'))
        expect(call?.url).toContain(`/resourceGroups/rg-app/providers/Microsoft.ContainerService/managedClusters/prod`)
        expect(resource?.id).toBe('rg-app/prod')
    })

    test('rejects an id that does not name a resource group', async () => {
        await expect(adapter().get('prod')).rejects.toThrow(ValidationError)
    })

    test('returns null when a cluster does not exist', async () => {
        stubFetch((url) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            return json({error: {code: 'ResourceNotFound', message: 'not found'}}, 404)
        })
        await expect(adapter().get('rg-app/nope')).resolves.toBeNull()
    })

    test('creates a cluster in an existing resource group with one system pool', async () => {
        const calls = stubFetch((url, init) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            if (url.includes('/resourceGroups/rg-app?')) return json({name: 'rg-app'})
            if (init?.method === 'PUT') return json(cluster('dev', 'rg-app', 'Creating'), 201)
            return json({error: {code: 'ResourceNotFound'}}, 404)
        })

        const created = await adapter().create({
            values: {clusterName: ' dev ', resourceGroup: 'rg-app', nodeCount: '3', vmSize: 'Standard_D2s_v3', location: 'westus'},
        })

        const put = calls.find((call) => call.init?.method === 'PUT')
        expect(put?.url).toBe(
            `${ENDPOINT}/subscriptions/${SUB}/resourceGroups/rg-app/providers/Microsoft.ContainerService/managedClusters/dev?api-version=2023-10-01`,
        )
        expect(JSON.parse(String(put?.init?.body))).toEqual({
            location: 'westus',
            properties: {
                dnsPrefix: 'dev-dns',
                agentPoolProfiles: [{name: 'nodepool1', count: 3, vmSize: 'Standard_D2s_v3', osType: 'Linux', mode: 'System'}],
            },
        })
        expect(created).toMatchObject({id: 'rg-app/dev', name: 'dev', status: 'Creating'})
    })

    test('defaults to one Standard_DS2_v2 node', async () => {
        const calls = stubFetch((url, init) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            if (url.includes('/resourceGroups/rg-app?')) return json({name: 'RG-App'})
            if (init?.method === 'PUT') return json(cluster('dev'), 201)
            return json({error: {code: 'ResourceNotFound'}}, 404)
        })

        await adapter().create({values: {clusterName: 'dev', resourceGroup: 'rg-app', nodeCount: '', vmSize: ''}})

        const body = JSON.parse(String(calls.find((call) => call.init?.method === 'PUT')?.init?.body))
        expect(body.properties.agentPoolProfiles[0]).toMatchObject({count: 1, vmSize: 'Standard_DS2_v2'})
        expect(typeof body.location).toBe('string')
    })

    test('refuses a resource group that does not exist, without a PUT', async () => {
        const calls = stubFetch((url) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            return json({error: {code: 'ResourceGroupNotFound'}}, 404)
        })

        await expect(adapter().create({values: {clusterName: 'dev', resourceGroup: 'rg-app'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls.some((call) => call.init?.method === 'PUT')).toBe(false)
    })

    test('refuses to overwrite an existing cluster', async () => {
        const calls = stubFetch((url) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            if (url.includes('/resourceGroups/rg-app?')) return json({name: 'rg-app'})
            return json(cluster('dev'))
        })

        await expect(adapter().create({values: {clusterName: 'dev', resourceGroup: 'rg-app'}})).rejects.toBeInstanceOf(ConflictError)
        expect(calls.some((call) => call.init?.method === 'PUT')).toBe(false)
    })

    test('derives a DNS prefix AKS accepts from an underscore or a long name', async () => {
        const calls = stubFetch((url, init) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            if (url.includes('/resourceGroups/rg-app?')) return json({name: 'rg-app'})
            if (init?.method === 'PUT') return json(cluster('dev'), 201)
            return json({error: {code: 'ResourceNotFound'}}, 404)
        })

        await adapter().create({values: {clusterName: 'dev_one', resourceGroup: 'rg-app'}})
        await adapter().create({values: {clusterName: 'a'.repeat(63), resourceGroup: 'rg-app'}})

        const prefixes = calls
            .filter((call) => call.init?.method === 'PUT')
            .map((call) => JSON.parse(String(call.init?.body)).properties.dnsPrefix as string)
        expect(prefixes[0]).toBe('dev-one-dns')
        expect(prefixes[1]).toMatch(/^a{50}-dns$/)
        expect(prefixes[1].length).toBeLessThanOrEqual(54)
    })

    test('serialises two creates of the same cluster so the second sees the first', async () => {
        let exists = false
        const calls = stubFetch(async (url, init) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            if (url.includes('/resourceGroups/rg-app?')) return json({name: 'rg-app'})
            if (init?.method === 'PUT') {
                await new Promise((resolve) => setTimeout(resolve, 10))
                exists = true
                return json(cluster('dev'), 201)
            }
            return exists ? json(cluster('dev')) : json({error: {code: 'ResourceNotFound'}}, 404)
        })

        const results = await Promise.allSettled([
            adapter().create({values: {clusterName: 'dev', resourceGroup: 'rg-app'}}),
            adapter().create({values: {clusterName: 'dev', resourceGroup: 'rg-app'}}),
        ])

        expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
        expect(calls.filter((call) => call.init?.method === 'PUT')).toHaveLength(1)
    })

    test('rejects invalid create input before calling the runtime', async () => {
        const calls = stubFetch(() => json({}))
        const invalid = [
            {resourceGroup: 'rg-app'},
            {clusterName: '-dev', resourceGroup: 'rg-app'},
            {clusterName: 'dev_', resourceGroup: 'rg-app'},
            {clusterName: 'a'.repeat(64), resourceGroup: 'rg-app'},
            {clusterName: 'dev'},
            {clusterName: 'dev', resourceGroup: 'rg-app', nodeCount: '0'},
            {clusterName: 'dev', resourceGroup: 'rg-app', nodeCount: '1001'},
            {clusterName: 'dev', resourceGroup: 'rg-app', nodeCount: '2.5'},
            {clusterName: 'dev', resourceGroup: 'rg-app', vmSize: 'Standard DS2'},
        ]

        for (const values of invalid) {
            await expect(adapter().create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('deletes a cluster addressed by resource group and name', async () => {
        const calls = stubFetch((url) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            return new Response(null, {status: 202})
        })

        await adapter().delete('rg-app/prod')

        const del = calls.find((call) => call.init?.method === 'DELETE')
        expect(del?.url).toBe(
            `${ENDPOINT}/subscriptions/${SUB}/resourceGroups/rg-app/providers/Microsoft.ContainerService/managedClusters/prod?api-version=2023-10-01`,
        )
    })

    test('refuses to delete an id without a resource group', async () => {
        await expect(adapter().delete('prod')).rejects.toBeInstanceOf(ValidationError)
    })

    test('sends the accept header the other Azure adapters send', async () => {
        // azureJson and cosmosJson both set it, and some ARM endpoints are
        // Accept-sensitive; diverging here makes error handling inconsistent.
        const calls = runtimeStub()
        await adapter().list()

        const headers = calls[0]?.init?.headers as Record<string, string> | undefined
        expect(headers?.accept).toBe('application/json')
    })

    test('treats an empty ARM response as no cluster rather than a parse error', async () => {
        stubFetch((url) => {
            if (url.endsWith('/subscriptions')) return json({value: [{subscriptionId: SUB}]})
            return new Response(null, {status: 204})
        })

        await expect(adapter().get('rg-app/prod')).resolves.toBeNull()
    })

    test('advertises list, create, inspect and delete', () => {
        const schema = adapter().schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name).sort()).toEqual([...schema.actions].sort())
    })
})

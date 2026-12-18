import {azure, azureLocation, type AzureRuntimeClient} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {AKS_DEFAULT_VM_SIZE, azureAksSchema} from '../cloud-spi/eksSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Talks to the Floci-AZ runtime's ARM surface for
 * Microsoft.ContainerService/managedClusters, verified against `floci/floci-az`
 * latest on 2026-12-16:
 *
 *   list   GET    /subscriptions/{s}/providers/Microsoft.ContainerService/managedClusters
 *   get    GET    /subscriptions/{s}/resourceGroups/{rg}/providers/Microsoft.ContainerService/managedClusters/{n}
 *   create PUT    same path, 201 with provisioningState Creating (k3s) or Succeeded (mocked)
 *   delete DELETE same path, 202 long-running operation, then 404
 *
 * With the Docker socket mounted a cluster is a k3s container and reaches
 * Succeeded in seconds. Without it, and not mocked
 * (FLOCI_AZ_SERVICES_AKS_MOCKED), a cluster settles at Failed: the console shows
 * that state as the runtime reports it.
 */
const API_VERSION = '2023-10-01'

interface ArmList<T> {
    value?: T[]
}

interface AgentPoolProfile {
    name?: string
    count?: number
    vmSize?: string
    osType?: string
    mode?: string
}

interface AksCluster {
    id?: string
    name?: string
    location?: string
    tags?: Record<string, string>
    properties?: {
        provisioningState?: string
        kubernetesVersion?: string
        currentKubernetesVersion?: string
        dnsPrefix?: string
        fqdn?: string
        enableRBAC?: boolean
        nodeResourceGroup?: string
        agentPoolProfiles?: AgentPoolProfile[]
    }
}

export class AzureAksAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'k8s' as const

    private subscriptionId: string | null = null

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureAksSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const body = await this.json<ArmList<AksCluster>>(
            `/subscriptions/${subscription}/providers/Microsoft.ContainerService/managedClusters?api-version=${API_VERSION}`,
        )
        return filterBySearch((body?.value ?? []).map(toResource), query.search)
    }

    async get(id: string): Promise<CloudResource | null> {
        const {resourceGroup, name} = parseId(id)
        const subscription = await this.subscription()
        const path = `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.ContainerService/managedClusters/${encodeURIComponent(name)}`

        const cluster = await this.json<AksCluster>(
            `${path}?api-version=${API_VERSION}`,
            {},
            {emptyOnNotFound: true},
        )
        return cluster ? toResource(cluster) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const name = clusterNameOf(values.clusterName ?? values.name)
        const resourceGroup = requiredText(values.resourceGroup, 'resourceGroup')
        const count = nodeCountOf(values.nodeCount)
        const vmSize = vmSizeOf(values.vmSize)
        const location = optionalText(values.location) || azureLocation()

        const subscription = await this.subscription()
        const path = this.clusterPath(subscription, resourceGroup, name)

        // Two creates of one name could both see 404 and both PUT, and a PUT on a taken name updates it.
        return withCreateLock(path.toLowerCase(), async () => {
            const group = await this.json(
                `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}?api-version=2021-04-01`,
                {},
                {emptyOnNotFound: true},
            )
            if (!group) throw new ValidationError(`Resource group ${resourceGroup} does not exist; create it first`)

            if (await this.json<AksCluster>(path, {}, {emptyOnNotFound: true})) {
                throw new ConflictError(`AKS cluster ${name} already exists in ${resourceGroup}`)
            }

            const created = await this.json<AksCluster>(path, {
                method: 'PUT',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify({
                    location,
                    properties: {
                        dnsPrefix: dnsPrefixOf(name),
                        agentPoolProfiles: [{name: 'nodepool1', count, vmSize, osType: 'Linux', mode: 'System'}],
                    },
                }),
            })
            if (!created) throw new RuntimeError('Floci-AZ returned no cluster for the create request')
            return toResource(created)
        })
    }

    async delete(id: string): Promise<void> {
        const {resourceGroup, name} = parseId(id)
        const subscription = await this.subscription()
        await this.json(this.clusterPath(subscription, resourceGroup, name), {method: 'DELETE'})
    }

    private clusterPath(subscription: string, resourceGroup: string, name: string): string {
        return `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.ContainerService/managedClusters/${encodeURIComponent(name)}?api-version=${API_VERSION}`
    }

    /** The runtime ignores the subscription id, but a real one keeps ids honest. */
    private async subscription(): Promise<string> {
        if (this.subscriptionId) return this.subscriptionId

        const body = await this.json<ArmList<{subscriptionId?: string}>>('/subscriptions')
        const id = body?.value?.[0]?.subscriptionId
        if (!id) throw new RuntimeError('Floci-AZ returned no subscription to scope cluster requests to')

        this.subscriptionId = id
        return id
    }

    /**
     * Mirrors the `azureJson`/`cosmosJson` helpers the other Azure adapters use:
     * ARM endpoints can be Accept-sensitive, and a 204 carries no body to parse.
     *
     * Several near-identical copies of this now exist under adapter-azure/. Worth
     * lifting onto AzureRuntimeClient once the open Azure PRs have merged — doing
     * it in parallel branches would only conflict.
     */
    private async json<T>(path: string, init: RequestInit = {}, options = {}): Promise<T | null> {
        const res = await this.client.fetch(
            path,
            {
                ...init,
                headers: {
                    accept: 'application/json',
                    ...(init.headers ?? {}),
                },
            },
            options,
        )
        if (!res || res.status === 204) return null

        const text = await res.text()
        if (!text) return null
        return JSON.parse(text) as T
    }
}

function toResource(cluster: AksCluster): CloudResource {
    const properties = cluster.properties ?? {}
    const name = cluster.name ?? ''
    const resourceGroup = resourceGroupOf(cluster.id ?? '')
    const pools = properties.agentPoolProfiles ?? []

    return {
        id: resourceGroup ? `${resourceGroup}/${name}` : name,
        name,
        cloud: 'azure',
        service: 'k8s',
        type: 'cluster',
        region: cluster.location ?? null,
        // ARM does not return a creation time for a managed cluster, and inventing
        // one would be fake data.
        createdAt: null,
        status: properties.provisioningState ?? null,
        version: properties.currentKubernetesVersion ?? properties.kubernetesVersion ?? null,
        metadata: {
            provider: 'azure',
            resourceId: cluster.id,
            resourceGroup,
            dnsPrefix: properties.dnsPrefix,
            fqdn: properties.fqdn,
            enableRBAC: properties.enableRBAC,
            nodeResourceGroup: properties.nodeResourceGroup,
            agentPools: pools,
            nodeCount: pools.reduce((total, pool) => total + (pool.count ?? 0), 0),
            tags: cluster.tags,
        },
    }
}

const createLocks = new Map<string, Promise<unknown>>()

function withCreateLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = createLocks.get(key) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(action)
    const tracked = run.catch(() => undefined)
    createLocks.set(key, tracked)
    void tracked.then(() => {
        if (createLocks.get(key) === tracked) createLocks.delete(key)
    })
    return run
}

/** AKS accepts 1 to 54 letters, digits and hyphens, so underscores become hyphens and the name is cut to leave room for the suffix. */
function dnsPrefixOf(name: string): string {
    return `${name.replace(/_/g, '-').slice(0, 50)}-dns`
}

const CLUSTER_NAME_PATTERN = /^[A-Za-z0-9](?:[-_A-Za-z0-9]{0,61}[A-Za-z0-9])?$/
const VM_SIZE_PATTERN = /^[A-Za-z0-9_]+$/

function optionalText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function requiredText(value: unknown, field: string): string {
    const text = optionalText(value)
    if (!text) throw new ValidationError(`${field} is required`)
    return text
}

function clusterNameOf(value: unknown): string {
    const name = optionalText(value)
    if (!CLUSTER_NAME_PATTERN.test(name)) {
        throw new ValidationError('clusterName must be 1-63 letters, numbers, hyphens or underscores, starting and ending with a letter or number')
    }
    return name
}

function nodeCountOf(value: unknown): number {
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return 1
    const text = typeof value === 'number' ? String(value) : optionalText(value)
    if (!/^[1-9][0-9]{0,3}$/.test(text) || Number(text) > 1000) {
        throw new ValidationError('nodeCount must be a whole number from 1 to 1000')
    }
    return Number(text)
}

function vmSizeOf(value: unknown): string {
    const size = optionalText(value) || AKS_DEFAULT_VM_SIZE
    if (!VM_SIZE_PATTERN.test(size)) throw new ValidationError('vmSize must be a VM size name such as Standard_DS2_v2')
    return size
}

/** ARM cannot address a cluster without its resource group, so the id carries both. */
function parseId(id: string): {resourceGroup: string; name: string} {
    const [resourceGroup, ...rest] = id.split('/')
    const name = rest.join('/')
    if (!resourceGroup || !name) {
        throw new ValidationError(`cluster id must be "resourceGroup/name", got "${id}"`)
    }
    return {resourceGroup, name}
}

function resourceGroupOf(resourceId: string): string {
    const match = resourceId.match(/resourceGroups\/([^/]+)/i)
    return match ? match[1] : ''
}

function filterBySearch(resources: CloudResource[], search?: string): CloudResource[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return resources
    return resources.filter((resource) => resource.name.toLowerCase().includes(normalized))
}

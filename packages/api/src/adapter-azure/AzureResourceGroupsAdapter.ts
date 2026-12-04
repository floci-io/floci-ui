import {azure, azureLocationIn, type AzureRuntimeClient} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AZURE_RESOURCE_GROUP_LOCATIONS,
    AZURE_RESOURCE_GROUP_NAME_MESSAGE,
    AZURE_RESOURCE_GROUP_NAME_PATTERN,
    azureResourceGroupsSchema,
} from '../cloud-spi/resourceGroupsSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Talks to the Floci-AZ runtime's ARM surface for Microsoft.Resources/resourceGroups:
 *
 *   list    GET    /subscriptions/{s}/resourcegroups
 *   get     GET    /subscriptions/{s}/resourcegroups/{rg}            -> 200, 404 when missing
 *   create  PUT    (same path as get)                                -> 201
 *   delete  DELETE (same path as get)                                -> 200, or 202 when it cascades
 *
 * Ids are the group's name: a group is addressed by its subscription and its name,
 * and the subscription is fixed.
 *
 * A PUT on a group that exists updates it in Azure, and the runtime answers 201 for
 * it as for a new one, so create checks first and refuses a name that is taken: a
 * create form that silently rewrites a group is not a create.
 *
 * A delete removes every resource in the group as well, in Azure and in a runtime
 * configured to cascade. The runtime finishes the cascade before it answers, so
 * there is no operation to poll.
 */
const API_VERSION = '2021-04-01'

/**
 * The taken-name check and the PUT run as one unit per name, or two concurrent
 * creates can both pass the check and the second silently updates the first.
 * Module-level for the same reason as in `AzureNetworkingAdapter`: every
 * account-scoped instance talks to the same Floci-AZ runtime.
 */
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

interface ArmList<T> {
    value?: T[]
}

interface ArmResourceGroup {
    id?: string
    name?: string
    location?: string
    managedBy?: string
    tags?: Record<string, string>
    properties?: {provisioningState?: string}
}

export class AzureResourceGroupsAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'resourcegroups' as const

    private subscriptionId: string | null = null

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureResourceGroupsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const body = await this.json<ArmList<ArmResourceGroup>>(`${await this.groupsPath()}?api-version=${API_VERSION}`)
        const resources = (body?.value ?? []).map(toResource)
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const group = await this.json<ArmResourceGroup>(
            `${await this.groupPath(requiredString(id, 'id'))}?api-version=${API_VERSION}`,
            {},
            {emptyOnNotFound: true},
        )
        return group ? toResource(group) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = requiredString(input.values.name, 'name')
        if (!new RegExp(AZURE_RESOURCE_GROUP_NAME_PATTERN).test(name)) {
            throw new ValidationError(`name is invalid. ${AZURE_RESOURCE_GROUP_NAME_MESSAGE}`)
        }
        const location = optionalLocation(input.values.location) ?? azureLocationIn(AZURE_RESOURCE_GROUP_LOCATIONS)

        // Group names are case-insensitive in Azure, so "RG" is taken when "rg" exists,
        // and the lock is keyed the same way.
        return withCreateLock(name.toLowerCase(), async () => {
            const taken = (await this.list()).find((group) => group.name.toLowerCase() === name.toLowerCase())
            if (taken) throw new ConflictError(`resource group ${taken.name} already exists`)

            await this.json(`${await this.groupPath(name)}?api-version=${API_VERSION}`, {
                method: 'PUT',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify({location}),
            })

            const created = await this.get(name)
            if (!created) throw new RuntimeError(`${name} was created but could not be read back`)
            return created
        })
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(
            `${await this.groupPath(requiredString(id, 'id'))}?api-version=${API_VERSION}`,
            {method: 'DELETE'},
            {emptyOnNotFound: true},
        )
    }

    /** The runtime ignores the subscription id, but a real one keeps the emitted ids honest. */
    private async subscription(): Promise<string> {
        if (this.subscriptionId) return this.subscriptionId

        const body = await this.json<ArmList<{subscriptionId?: string}>>('/subscriptions')
        const id = body?.value?.[0]?.subscriptionId
        if (!id) throw new RuntimeError('Floci-AZ returned no subscription to scope resource group requests to')

        this.subscriptionId = id
        return id
    }

    private async groupsPath(): Promise<string> {
        return `/subscriptions/${await this.subscription()}/resourcegroups`
    }

    private async groupPath(name: string): Promise<string> {
        return `${await this.groupsPath()}/${encodeURIComponent(name)}`
    }

    private async json<T>(path: string, init: RequestInit = {}, options = {}): Promise<T | null> {
        const res = await this.client.fetch(path, {...init, headers: {accept: 'application/json', ...(init.headers ?? {})}}, options)
        if (!res || res.status === 204) return null

        const text = await res.text()
        if (!text) return null
        return JSON.parse(text) as T
    }
}

function toResource(group: ArmResourceGroup): CloudResource {
    const name = group.name ?? ''
    return {
        id: name,
        name,
        cloud: 'azure',
        service: 'resourcegroups',
        type: 'resource-group',
        region: group.location ?? null,
        // ARM returns no creation time for a group, and inventing one would be fake data.
        createdAt: null,
        status: group.properties?.provisioningState,
        metadata: {
            provider: 'azure',
            resourceId: group.id,
            provisioningState: group.properties?.provisioningState,
            managedBy: group.managedBy,
            // The inspector reads tags as key and value pairs, the shape the other
            // services hand it, not ARM's map.
            tags: Object.entries(group.tags ?? {}).map(([key, value]) => ({key, value})),
        },
    }
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalLocation(value: unknown): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const text = requiredString(value, 'location')
    if (!(AZURE_RESOURCE_GROUP_LOCATIONS as readonly string[]).includes(text)) {
        throw new ValidationError(`location must be one of: ${AZURE_RESOURCE_GROUP_LOCATIONS.join(', ')}`)
    }
    return text
}

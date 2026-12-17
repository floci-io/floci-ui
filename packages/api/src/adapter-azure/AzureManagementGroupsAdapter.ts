import type {AzureRuntimeClient} from '../azure'
import {azure} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AZURE_MANAGEMENT_GROUP_NAME_MESSAGE,
    AZURE_MANAGEMENT_GROUP_NAME_PATTERN,
    azureManagementGroupsSchema,
} from '../cloud-spi/organizationsSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Talks to the Floci-AZ runtime's Microsoft.Management surface:
 *
 *   list    GET    /providers/Microsoft.Management/managementGroups
 *   get     GET    .../managementGroups/{name}?$expand=children   -> 200, 404 when missing
 *   create  PUT    .../managementGroups/{name}                    -> 200
 *   delete  DELETE .../managementGroups/{name}                    -> 204, 409 while it has children
 *
 * The list carries only the display name and the tenant. The parent and the children,
 * groups and subscriptions alike, come from the get with `$expand=children`.
 *
 * A PUT on a group that exists updates it, and without a parent it moves the group
 * to the tenant root, so create checks first and refuses a taken name rather than
 * silently re-parenting. The check and the PUT run as one unit per name.
 */
const API_VERSION = '2023-04-01'
const BASE = '/providers/Microsoft.Management/managementGroups'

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

interface ArmChild {
    type?: string
    id?: string
    name?: string
    displayName?: string
}

interface ArmManagementGroup {
    id?: string
    name?: string
    type?: string
    properties?: {
        tenantId?: string
        displayName?: string
        details?: {
            version?: number
            updatedTime?: string
            parent?: {id?: string; name?: string; displayName?: string}
        }
        children?: ArmChild[]
    }
}

interface ArmList<T> {
    value?: T[]
    '@nextLink'?: string | null
    nextLink?: string | null
}

export class AzureManagementGroupsAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'organizations' as const

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureManagementGroupsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const resources = (await this.listAll()).map(toResource)
        const search = query.search?.trim().toLowerCase()
        return search
            ? resources.filter((resource) =>
                [resource.name, String(resource.metadata.displayName ?? '')].some((text) => text.toLowerCase().includes(search)))
            : resources
    }

    /** Follows the list's next link, as the other Azure adapters do, and refuses a loop. */
    private async listAll(): Promise<ArmManagementGroup[]> {
        const groups: ArmManagementGroup[] = []
        const seen = new Set<string>()
        let next: string | null = `${BASE}?api-version=${API_VERSION}`
        while (next) {
            if (seen.has(next) || seen.size >= 100) throw new RuntimeError('Azure runtime returned a pagination loop')
            seen.add(next)
            const page: ArmList<ArmManagementGroup> | null = await this.json<ArmList<ArmManagementGroup>>(next)
            groups.push(...(page?.value ?? []))
            const link: string | null | undefined = page?.['@nextLink'] ?? page?.nextLink
            if (!link) break
            const url: URL = new URL(link, this.client.endpoint)
            next = url.pathname + url.search
        }
        return groups
    }

    async get(id: string): Promise<CloudResource | null> {
        const group = await this.json<ArmManagementGroup>(
            `${groupPath(requiredString(id, 'id'))}?api-version=${API_VERSION}&$expand=children`,
            {},
            {emptyOnNotFound: true},
        )
        return group ? toResource(group) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = requiredString(input.values.name, 'name')
        if (!new RegExp(AZURE_MANAGEMENT_GROUP_NAME_PATTERN).test(name)) {
            throw new ValidationError(`name is invalid. ${AZURE_MANAGEMENT_GROUP_NAME_MESSAGE}`)
        }
        const displayName = optionalString(input.values.displayName, 'displayName')
        const parent = optionalString(input.values.parent, 'parent')

        return withCreateLock(name.toLowerCase(), async () => {
            if (await this.get(name)) throw new ConflictError(`management group ${name} already exists`)

            await this.json(`${groupPath(name)}?api-version=${API_VERSION}`, {
                method: 'PUT',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify({
                    properties: {
                        displayName: displayName ?? name,
                        ...(parent ? {details: {parent: {id: groupPath(parent)}}} : {}),
                    },
                }),
            })

            const created = await this.get(name)
            if (!created) throw new RuntimeError(`${name} was created but could not be read back`)
            return created
        })
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(
            `${groupPath(requiredString(id, 'id'))}?api-version=${API_VERSION}`,
            {method: 'DELETE'},
            {emptyOnNotFound: true},
        )
    }

    private async json<T>(path: string, init: RequestInit = {}, options = {}): Promise<T | null> {
        const res = await this.client.fetch(path, {...init, headers: {accept: 'application/json', ...(init.headers ?? {})}}, options)
        if (!res || res.status === 204) return null

        const text = await res.text()
        if (!text) return null
        return JSON.parse(text) as T
    }
}

function groupPath(name: string): string {
    return `${BASE}/${encodeURIComponent(name)}`
}

function toResource(group: ArmManagementGroup): CloudResource {
    const name = group.name ?? ''
    const details = group.properties?.details
    const children = group.properties?.children
    return {
        id: name,
        name,
        cloud: 'azure',
        service: 'organizations',
        type: 'management-group',
        region: null,
        // ARM returns no creation time, only the last update, and inventing one would be fake data.
        createdAt: null,
        // The tenant root group is named for the tenant, and the runtime refuses to delete it.
        ...(name && name === group.properties?.tenantId ? {unavailableActions: {delete: 'The tenant root group cannot be deleted.'}} : {}),
        metadata: {
            provider: 'azure',
            resourceId: group.id,
            displayName: group.properties?.displayName,
            tenantId: group.properties?.tenantId,
            parentId: details?.parent?.name,
            parentDisplayName: details?.parent?.displayName,
            updatedTime: details?.updatedTime,
            // Only the get expands the children, so the list leaves these unset.
            ...(children
                ? {
                    childGroups: children.filter((child) => child.type !== '/subscriptions').map(toChild),
                    subscriptions: children.filter((child) => child.type === '/subscriptions').map(toChild),
                }
                : {}),
        },
    }
}

/** The inspector prints an array of strings legibly and an array of objects as raw JSON. */
function toChild(child: ArmChild): string {
    const name = child.name ?? ''
    return child.displayName && child.displayName !== name ? `${child.displayName} (${name})` : name
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    return requiredString(value, field)
}

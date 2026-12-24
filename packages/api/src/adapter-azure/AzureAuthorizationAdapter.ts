import {azure, type AzureRuntimeClient} from '../azure'
import {ConflictError, NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {AZURE_GUID_PATTERN, AZURE_ROLE_PRINCIPAL_TYPES, azureAuthorizationSchema} from '../cloud-spi/authorizationSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Talks to the Floci-AZ runtime's Microsoft.Authorization RBAC surface:
 *
 *   list    GET    /subscriptions/{s}/providers/Microsoft.Authorization/roleDefinitions
 *           GET    /subscriptions/{s}/providers/Microsoft.Authorization/roleAssignments
 *   get     GET    {resource id}                -> 200, 404 when missing
 *   create  PUT    {assignment id}              -> 201, or 200 on a re-PUT of the same name
 *   delete  DELETE {assignment id}              -> 200, or 204 when there is none
 *
 * Definitions and assignments share one list, told apart by `type`. Assignments listed
 * at the subscription include those of its resource groups. Role definitions are
 * Azure's built-in ones: the runtime answers custom ones with 501, so they are read only.
 *
 * An id is `<kind>|<percent-encoded ARM resource id>`. It is checked against the
 * subscription and the Authorization path before it becomes a request path.
 *
 * A PUT on a name that exists updates it, so create checks first and refuses a taken
 * name. The runtime itself refuses the same principal, role and scope under a second
 * name with 409.
 */
const API_VERSION = '2022-04-01'
const AUTHORIZATION = 'providers/Microsoft.Authorization'
const GUID = AZURE_GUID_PATTERN

type RbacKind = 'roleAssignment' | 'roleDefinition'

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
    nextLink?: string | null
}

interface ArmPermission {
    actions?: string[]
    notActions?: string[]
    dataActions?: string[]
    notDataActions?: string[]
}

interface ArmRbac {
    id?: string
    name?: string
    properties?: {
        roleName?: string
        type?: string
        description?: string
        assignableScopes?: string[]
        permissions?: ArmPermission[]
        roleDefinitionId?: string
        principalId?: string
        principalType?: string
        scope?: string
        condition?: string | null
        createdOn?: string | null
        updatedOn?: string | null
    }
}

export class AzureAuthorizationAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'authorization' as const

    private subscriptionId: string | null = null
    private roleNames: Map<string, string> | null = null

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureAuthorizationSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const kind = query.filters?.kind
        const base = `/subscriptions/${subscription}/${AUTHORIZATION}`

        const assignments = kind === 'roleDefinition'
            ? []
            : await this.armList(`${base}/roleAssignments?api-version=${API_VERSION}`)
        const definitions = kind === 'roleAssignment'
            ? []
            : await this.armList(`${base}/roleDefinitions?api-version=${API_VERSION}`)
        const names = definitions.length > 0 ? this.rememberRoleNames(definitions) : await this.knownRoleNames()

        const resources = [
            ...assignments.map((item) => toResource('roleAssignment', item, names)),
            ...definitions
                .map((item) => toResource('roleDefinition', item, names))
                .sort((a, b) => a.name.localeCompare(b.name)),
        ]
        const search = query.search?.trim().toLowerCase()
        return search
            ? resources.filter((resource) =>
                resource.name.toLowerCase().includes(search)
                || String(resource.metadata.roleName ?? '').toLowerCase().includes(search)
                || String(resource.metadata.principalId ?? '').toLowerCase().includes(search))
            : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const {kind, armId} = await this.parseId(id)
        const item = await this.json<ArmRbac>(`${armId}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
        if (!item) return null
        return toResource(kind, item, kind === 'roleAssignment' ? await this.knownRoleNames() : new Map(), true)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const subscription = await this.subscription()
        const roleGuid = await this.roleGuid(input.values.role)
        const principalId = requiredGuid(input.values.principalId, 'principalId')
        const principalType = optionalString(input.values.principalType)
        if (principalType && !(AZURE_ROLE_PRINCIPAL_TYPES as readonly string[]).includes(principalType)) {
            throw new ValidationError(`principalType must be one of: ${AZURE_ROLE_PRINCIPAL_TYPES.join(', ')}`)
        }
        const name = optionalString(input.values.name)
        if (name && !new RegExp(GUID).test(name)) throw new ValidationError('name must be a GUID')

        const scope = assignmentScope(subscription, input.values.resourceGroup)
        const armId = `${scope}/${AUTHORIZATION}/roleAssignments/${name ?? crypto.randomUUID()}`
        const body = {
            properties: compact({
                roleDefinitionId: `/subscriptions/${subscription}/${AUTHORIZATION}/roleDefinitions/${roleGuid}`,
                principalId,
                principalType,
                description: optionalString(input.values.description),
            }),
        }

        // Names are case-insensitive in Azure, so the lock and the check are keyed the same way.
        return withCreateLock(armId.toLowerCase(), async () => {
            const taken = await this.json<ArmRbac>(`${armId}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
            if (taken) throw new ConflictError(`role assignment ${name} already exists`)

            await this.json(`${armId}?api-version=${API_VERSION}`, {
                method: 'PUT',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify(body),
            })

            const created = await this.get(makeId('roleAssignment', armId))
            if (!created) throw new RuntimeError('The role assignment was created but could not be read back')
            return created
        })
    }

    async delete(id: string): Promise<void> {
        const {kind, armId} = await this.parseId(id)
        if (kind === 'roleDefinition') throw new NotSupportedError('Built-in role definitions cannot be deleted')
        await this.client.fetch(`${armId}?api-version=${API_VERSION}`, {method: 'DELETE'}, {emptyOnNotFound: true})
    }

    /** The picked option is a definition's resource id, so the GUID comes out of the checked id. */
    private async roleGuid(value: unknown): Promise<string> {
        const picked = requiredString(value, 'role')
        const {kind, armId} = await this.parseId(picked)
        if (kind !== 'roleDefinition') throw new ValidationError('role must be a role definition')
        return armId.slice(armId.lastIndexOf('/') + 1)
    }

    /** Built-in roles do not change while the runtime runs, so the names are read once. */
    private async knownRoleNames(): Promise<Map<string, string>> {
        if (this.roleNames) return this.roleNames
        const subscription = await this.subscription()
        const definitions = await this.armList(`/subscriptions/${subscription}/${AUTHORIZATION}/roleDefinitions?api-version=${API_VERSION}`)
        return this.rememberRoleNames(definitions)
    }

    private rememberRoleNames(definitions: ArmRbac[]): Map<string, string> {
        if (definitions.length === 0) return this.roleNames ?? new Map()
        this.roleNames = new Map(
            definitions.flatMap((item) => (item.name && item.properties?.roleName ? [[item.name.toLowerCase(), item.properties.roleName] as const] : [])),
        )
        return this.roleNames
    }

    /** Follows nextLink, as the other Azure adapters do, and refuses a loop. */
    private async armList(path: string): Promise<ArmRbac[]> {
        const items: ArmRbac[] = []
        const seen = new Set<string>()
        let next: string | null = path
        while (next) {
            if (seen.has(next) || seen.size >= 100) throw new RuntimeError('Azure runtime returned a pagination loop')
            seen.add(next)
            const page: ArmList<ArmRbac> | null = await this.json<ArmList<ArmRbac>>(next)
            items.push(...(page?.value ?? []))
            if (!page?.nextLink) break
            const url: URL = new URL(page.nextLink, this.client.endpoint)
            next = url.pathname + url.search
        }
        return items
    }

    /** The runtime ignores the subscription id, but a real one keeps the emitted ids honest. */
    private async subscription(): Promise<string> {
        if (this.subscriptionId) return this.subscriptionId

        const body = await this.json<ArmList<{subscriptionId?: string}>>('/subscriptions')
        const id = body?.value?.[0]?.subscriptionId
        if (!id) throw new RuntimeError('Floci-AZ returned no subscription to scope role requests to')

        this.subscriptionId = id
        return id
    }

    private async parseId(id: string): Promise<{kind: RbacKind; armId: string}> {
        const separator = id.indexOf('|')
        const kind = separator < 0 ? null : id.slice(0, separator)
        if (kind !== 'roleAssignment' && kind !== 'roleDefinition') throw new ValidationError('Invalid role id')

        let armId: string
        try {
            armId = decodeURIComponent(id.slice(separator + 1))
        } catch {
            throw new ValidationError('Invalid role id')
        }

        const subscription = await this.subscription()
        const scope = kind === 'roleDefinition' ? '' : '(?:/resourceGroups/[A-Za-z0-9_.()\\-]+)?'
        const guid = GUID.slice(1, -1)
        const shape = new RegExp(`^/subscriptions/${escapeRegExp(subscription)}${scope}/${AUTHORIZATION}/${kind}s/${guid}$`, 'i')
        if (!shape.test(armId)) throw new ValidationError('Invalid role id')

        return {kind, armId}
    }

    private async json<T>(path: string, init: RequestInit = {}, options = {}): Promise<T | null> {
        const res = await this.client.fetch(path, {...init, headers: {accept: 'application/json', ...(init.headers ?? {})}}, options)
        if (!res || res.status === 204) return null

        const text = await res.text()
        if (!text) return null
        return JSON.parse(text) as T
    }
}

function makeId(kind: RbacKind, armId: string): string {
    return `${kind}|${encodeURIComponent(armId)}`
}

function toResource(kind: RbacKind, item: ArmRbac, roleNames: Map<string, string>, detail = false): CloudResource {
    const props = item.properties ?? {}
    const armId = item.id ?? ''
    const base = {provider: 'azure', resourceId: armId, description: props.description}

    if (kind === 'roleDefinition') {
        const permissions = props.permissions ?? []
        const gather = (key: keyof ArmPermission) => permissions.flatMap((permission) => permission[key] ?? [])
        return {
            id: makeId(kind, armId),
            name: props.roleName ?? item.name ?? '',
            cloud: 'azure',
            service: 'authorization',
            type: kind,
            region: null,
            createdAt: props.createdOn ?? null,
            unavailableActions: {delete: 'Built-in role definitions are read only.'},
            metadata: {
                ...base,
                roleName: props.roleName,
                roleType: props.type,
                roleGuid: item.name,
                ...(detail
                    ? {
                        assignableScopes: props.assignableScopes ?? [],
                        actions: gather('actions'),
                        notActions: gather('notActions'),
                        dataActions: gather('dataActions'),
                        notDataActions: gather('notDataActions'),
                    }
                    : {}),
            },
        }
    }

    const roleGuid = props.roleDefinitionId?.slice(props.roleDefinitionId.lastIndexOf('/') + 1).toLowerCase() ?? ''
    return {
        id: makeId(kind, armId),
        name: item.name ?? '',
        cloud: 'azure',
        service: 'authorization',
        type: kind,
        region: null,
        createdAt: props.createdOn ?? null,
        metadata: {
            ...base,
            roleName: roleNames.get(roleGuid) ?? roleGuid,
            roleDefinitionId: props.roleDefinitionId,
            principalId: props.principalId,
            principalType: props.principalType,
            scope: props.scope,
            condition: props.condition ?? undefined,
        },
    }
}

function assignmentScope(subscription: string, resourceGroup: unknown): string {
    const group = optionalString(resourceGroup)
    if (!group) return `/subscriptions/${subscription}`
    if (!/^[\w.()-]+$/.test(group)) throw new ValidationError('resourceGroup is invalid')
    return `/subscriptions/${subscription}/resourceGroups/${group}`
}

function requiredGuid(value: unknown, field: string): string {
    const text = requiredString(value, field)
    if (!new RegExp(GUID).test(text)) throw new ValidationError(`${field} must be a GUID`)
    return text
}

function compact(values: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

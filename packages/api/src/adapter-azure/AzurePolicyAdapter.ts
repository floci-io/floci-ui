import {azure, type AzureRuntimeClient} from '../azure'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AZURE_POLICY_ENFORCEMENT_MODES,
    AZURE_POLICY_NAME_MESSAGE,
    AZURE_POLICY_NAME_PATTERN,
    azurePolicySchema,
} from '../cloud-spi/governanceSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Talks to the Floci-AZ runtime's Microsoft.Authorization policy surface:
 *
 *   list    GET    /subscriptions/{s}/providers/Microsoft.Authorization/policyDefinitions?$filter=policyType eq 'Custom'
 *           GET    /subscriptions/{s}/providers/Microsoft.Authorization/policyAssignments
 *   get     GET    {resource id}                -> 200, 404 when missing
 *   create  PUT    {resource id}                -> 201 for a new one and for an update alike
 *   delete  DELETE {resource id}                -> 200 or 204, 400 while an assignment uses the definition
 *
 * Definitions and assignments share one list, told apart by `type`. The assignment
 * list also holds the assignments of the subscription's resource groups.
 *
 * An id is `<kind>|<percent-encoded ARM resource id>`. It is checked against the
 * subscription and the policy path before it becomes a request path, so an id cannot
 * address anything else.
 *
 * A PUT on a name that exists updates it, so create checks first and refuses a taken
 * name, as one unit per name.
 */
const API_VERSION = '2025-03-01'
const AUTHORIZATION = 'providers/Microsoft.Authorization'

type PolicyKind = 'definition' | 'assignment'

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

interface ArmPolicy {
    id?: string
    name?: string
    properties?: {
        displayName?: string
        description?: string
        policyType?: string
        mode?: string
        version?: string
        policyRule?: unknown
        parameters?: Record<string, unknown>
        policyDefinitionId?: string
        scope?: string
        enforcementMode?: string
        definitionVersion?: string
        metadata?: {createdOn?: string; updatedOn?: string}
    }
    systemData?: {createdAt?: string}
}

export class AzurePolicyAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'governance' as const

    private subscriptionId: string | null = null

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azurePolicySchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const kind = query.filters?.kind
        const base = `/subscriptions/${subscription}/${AUTHORIZATION}`

        const definitions = kind === 'assignment'
            ? []
            : await this.armList(`${base}/policyDefinitions?api-version=${API_VERSION}&$filter=${encodeURIComponent("policyType eq 'Custom'")}`)
        const assignments = kind === 'definition'
            ? []
            : await this.armList(`${base}/policyAssignments?api-version=${API_VERSION}`)

        const resources = [
            ...definitions.map((policy) => toResource('definition', policy)),
            ...assignments.map((policy) => toResource('assignment', policy)),
        ]
        const search = query.search?.trim().toLowerCase()
        return search
            ? resources.filter((resource) =>
                resource.name.toLowerCase().includes(search)
                || String(resource.metadata.displayName ?? '').toLowerCase().includes(search))
            : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const {kind, armId} = await this.parseId(id)
        const policy = await this.json<ArmPolicy>(`${armId}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
        return policy ? toResource(kind, policy) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const kind = policyKind(input.values.kind)
        const name = requiredString(input.values.name, 'name')
        if (!new RegExp(AZURE_POLICY_NAME_PATTERN, 'v').test(name)) {
            throw new ValidationError(`name is invalid. ${AZURE_POLICY_NAME_MESSAGE}`)
        }

        const subscription = await this.subscription()
        const armId = kind === 'definition'
            ? `/subscriptions/${subscription}/${AUTHORIZATION}/policyDefinitions/${name}`
            : `${assignmentScope(subscription, input.values.resourceGroup)}/${AUTHORIZATION}/policyAssignments/${name}`
        const body = kind === 'definition'
            ? definitionBody(input.values)
            : assignmentBody(input.values, subscription)

        // Names are case-insensitive in Azure, so the lock and the check are keyed the same way.
        return withCreateLock(armId.toLowerCase(), async () => {
            const taken = await this.json<ArmPolicy>(`${armId}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
            if (taken) throw new ConflictError(`policy ${kind} ${name} already exists`)

            await this.json(`${armId}?api-version=${API_VERSION}`, {
                method: 'PUT',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify(body),
            })

            const created = await this.get(makeId(kind, armId))
            if (!created) throw new RuntimeError(`${name} was created but could not be read back`)
            return created
        })
    }

    async delete(id: string): Promise<void> {
        const {armId} = await this.parseId(id)
        await this.client.fetch(`${armId}?api-version=${API_VERSION}`, {method: 'DELETE'}, {emptyOnNotFound: true})
    }

    /** Follows nextLink, as the other Azure adapters do, and refuses a loop. */
    private async armList(path: string): Promise<ArmPolicy[]> {
        const policies: ArmPolicy[] = []
        const seen = new Set<string>()
        let next: string | null = path
        while (next) {
            if (seen.has(next) || seen.size >= 100) throw new RuntimeError('Azure runtime returned a pagination loop')
            seen.add(next)
            const page: ArmList<ArmPolicy> | null = await this.json<ArmList<ArmPolicy>>(next)
            policies.push(...(page?.value ?? []))
            if (!page?.nextLink) break
            const url: URL = new URL(page.nextLink, this.client.endpoint)
            next = url.pathname + url.search
        }
        return policies
    }

    /** The runtime ignores the subscription id, but a real one keeps the emitted ids honest. */
    private async subscription(): Promise<string> {
        if (this.subscriptionId) return this.subscriptionId

        const body = await this.json<ArmList<{subscriptionId?: string}>>('/subscriptions')
        const id = body?.value?.[0]?.subscriptionId
        if (!id) throw new RuntimeError('Floci-AZ returned no subscription to scope policy requests to')

        this.subscriptionId = id
        return id
    }

    private async parseId(id: string): Promise<{kind: PolicyKind; armId: string}> {
        const separator = id.indexOf('|')
        const kind = separator < 0 ? null : id.slice(0, separator)
        if (kind !== 'definition' && kind !== 'assignment') throw new ValidationError('Invalid policy id')

        let armId: string
        try {
            armId = decodeURIComponent(id.slice(separator + 1))
        } catch {
            throw new ValidationError('Invalid policy id')
        }

        const subscription = await this.subscription()
        const segment = kind === 'definition' ? 'policyDefinitions' : 'policyAssignments'
        const scope = kind === 'definition' ? '' : '(?:/resourceGroups/[A-Za-z0-9_.()\\-]+)?'
        const shape = new RegExp(`^/subscriptions/${escapeRegExp(subscription)}${scope}/${AUTHORIZATION}/${segment}/[A-Za-z0-9_()\\-]+$`, 'i')
        if (!shape.test(armId)) throw new ValidationError('Invalid policy id')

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

function makeId(kind: PolicyKind, armId: string): string {
    return `${kind}|${encodeURIComponent(armId)}`
}

function toResource(kind: PolicyKind, policy: ArmPolicy): CloudResource {
    const props = policy.properties ?? {}
    const armId = policy.id ?? ''
    const common = {
        provider: 'azure',
        resourceId: armId,
        displayName: props.displayName,
        description: props.description,
    }
    const metadata = kind === 'definition'
        ? {
            ...common,
            policyType: props.policyType,
            mode: props.mode,
            version: props.version,
            policyRule: props.policyRule,
            parameters: props.parameters,
        }
        : {
            ...common,
            policyDefinitionId: props.policyDefinitionId,
            scope: props.scope,
            enforcementMode: props.enforcementMode,
            // The inspector shows a list of strings legibly and an object as raw JSON.
            parameterValues: Object.entries(props.parameters ?? {}).map(
                ([key, entry]) => `${key}: ${formatValue((entry as {value?: unknown} | null)?.value)}`,
            ),
        }

    return {
        id: makeId(kind, armId),
        name: policy.name ?? '',
        cloud: 'azure',
        service: 'governance',
        type: kind,
        region: null,
        createdAt: policy.systemData?.createdAt ?? props.metadata?.createdOn ?? null,
        metadata,
    }
}

function definitionBody(values: Record<string, unknown>): Record<string, unknown> {
    const rule = parseJson(values.policyRule, 'policyRule', true)
    const parameters = parseJson(values.definitionParameters, 'definitionParameters', false)
    return {
        properties: compact({
            displayName: optionalString(values.displayName),
            description: optionalString(values.description),
            mode: optionalString(values.mode) ?? 'Indexed',
            policyRule: rule,
            parameters,
        }),
    }
}

function assignmentBody(values: Record<string, unknown>, subscription: string): Record<string, unknown> {
    const definition = requiredString(values.definition, 'definition')
    const enforcementMode = optionalString(values.enforcementMode) ?? 'Default'
    if (!(AZURE_POLICY_ENFORCEMENT_MODES as readonly string[]).includes(enforcementMode)) {
        throw new ValidationError(`enforcementMode must be one of: ${AZURE_POLICY_ENFORCEMENT_MODES.join(', ')}`)
    }

    const given = parseJson(values.parameters, 'parameters', false)
    if (given !== undefined && (given === null || typeof given !== 'object' || Array.isArray(given))) {
        throw new ValidationError('parameters must be a JSON object of names and values')
    }
    const parameters = given && Object.fromEntries(Object.entries(given as Record<string, unknown>).map(([key, value]) => [key, {value}]))

    return {
        properties: compact({
            displayName: optionalString(values.displayName),
            description: optionalString(values.description),
            policyDefinitionId: definition.startsWith('/')
                ? definition
                : `/subscriptions/${subscription}/${AUTHORIZATION}/policyDefinitions/${definition}`,
            enforcementMode,
            parameters,
        }),
    }
}

function assignmentScope(subscription: string, resourceGroup: unknown): string {
    const group = optionalString(resourceGroup)
    if (!group) return `/subscriptions/${subscription}`
    if (!/^[\w.()-]+$/.test(group)) throw new ValidationError('resourceGroup is invalid')
    return `/subscriptions/${subscription}/resourceGroups/${group}`
}

function policyKind(value: unknown): PolicyKind {
    if (value === 'definition' || value === 'assignment') return value
    throw new ValidationError('kind must be definition or assignment')
}

function parseJson(value: unknown, field: string, required: boolean): unknown {
    const text = optionalString(value)
    if (!text) {
        if (required) throw new ValidationError(`${field} is required`)
        return undefined
    }
    try {
        return JSON.parse(text)
    } catch {
        throw new ValidationError(`${field} must be valid JSON`)
    }
}

function compact(values: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

function formatValue(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value)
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

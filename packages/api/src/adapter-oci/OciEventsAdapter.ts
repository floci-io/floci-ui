import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    OCI_EVENT_ACTION_TYPES,
    OCI_EVENT_RULE_STATES,
    ociEventsSchema,
    type OciEventActionType,
} from '../cloud-spi/ociEventsSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
    UpdateResourceInput,
} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Events (`/20181201/rules`) as `events` resources. Every operation is
 * synchronous:
 *
 *   POST   /rules                   -> 200 Rule with actions and etag; 400 for invalid condition or missing target
 *   GET    /rules?compartmentId=    -> bare array of RuleSummary (no actions) with opc-next-page
 *   GET    /rules/{id}              -> 200 Rule with actions: { actions: [...] }
 *   PUT    /rules/{id}              -> 200 updated Rule (used to enable or disable a rule)
 *   DELETE /rules/{id}              -> 204
 */

const API = '/20181201'
const RULE_NAME_MAX_LENGTH = 255
const RULE_OCID_PATTERN = /^ocid1\.eventrule\.[A-Za-z0-9._-]+$/

const TARGET_FIELD_BY_ACTION: Record<OciEventActionType, 'topicId' | 'streamId' | 'functionId'> = {
    ONS: 'topicId',
    OSS: 'streamId',
    FAAS: 'functionId',
}

interface OciEventAction {
    id?: string
    actionType?: string
    isEnabled?: boolean
    lifecycleState?: string
    lifecycleMessage?: string
    description?: string
    topicId?: string
    streamId?: string
    functionId?: string
}

interface OciEventRule {
    id?: string
    displayName?: string
    description?: string
    lifecycleState?: string
    lifecycleMessage?: string
    condition?: string
    compartmentId?: string
    isEnabled?: boolean
    timeCreated?: string
    actions?: {actions?: OciEventAction[]}
    freeformTags?: Record<string, string>
    definedTags?: Record<string, Record<string, unknown>>
}

export class OciEventsAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'events' as const
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'events', 'Events')
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociEventsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const state = text(query.filters?.state)
        if (state && !(OCI_EVENT_RULE_STATES as readonly string[]).includes(state)) {
            throw new ValidationError(`state must be one of ${OCI_EVENT_RULE_STATES.join(', ')}`)
        }
        const params = new URLSearchParams({compartmentId: this.client.tenancyId})
        if (state) params.set('lifecycleState', state)
        const rules = await this.client.listAll<OciEventRule>(`${API}/rules?${params.toString()}`)
        const rows = rules.map((rule) => this.toResource(rule))
        const search = query.search?.trim().toLowerCase()
        if (!search) return rows
        return rows.filter((row) =>
            row.name.toLowerCase().includes(search)
            || row.id.toLowerCase().includes(search)
            || String(row.metadata.condition ?? '').toLowerCase().includes(search))
    }

    async get(id: string): Promise<CloudResource | null> {
        assertRuleId(id)
        const rule = await this.client.json<OciEventRule>(this.rulePath(id), {}, {emptyOnNotFound: true})
        return rule ? this.toResource(rule) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const displayName = text(values.name ?? values.displayName)
        if (!displayName || displayName.length > RULE_NAME_MAX_LENGTH) {
            throw new ValidationError(`name is required and at most ${RULE_NAME_MAX_LENGTH} characters`)
        }
        // Keep the exact condition string for Floci-OCI so whitespace and malformed JSON are preserved as sent.
        const condition = values.condition
        if (typeof condition !== 'string' || !condition.trim()) throw new ValidationError('condition is required')

        const description = text(values.description)
        const isEnabled = values.isEnabled === undefined || values.isEnabled === ''
            ? true
            : parseBoolean(values.isEnabled, 'isEnabled')

        const actionType = (text(values.actionType) || 'ONS') as OciEventActionType
        if (!(OCI_EVENT_ACTION_TYPES as readonly string[]).includes(actionType)) {
            throw new ValidationError(`actionType must be one of ${OCI_EVENT_ACTION_TYPES.join(', ')}`)
        }
        const targetField = TARGET_FIELD_BY_ACTION[actionType]
        const targetId = text(values[targetField])
        if (!targetId) throw new ValidationError(`${targetField} is required for ${actionType} actions`)

        const rule = await this.client.json<OciEventRule>(`${API}/rules`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                compartmentId: this.client.tenancyId,
                displayName,
                ...(description ? {description} : {}),
                condition,
                isEnabled,
                actions: {
                    actions: [
                        {
                            actionType,
                            isEnabled: true,
                            [targetField]: targetId,
                        },
                    ],
                },
            }),
        })
        if (!rule?.id) throw new RuntimeError('OCI Events returned no rule id')
        return this.toResource(rule)
    }

    async update(id: string, input: UpdateResourceInput): Promise<CloudResource> {
        assertRuleId(id)
        const isEnabled = parseBoolean(input.values.isEnabled, 'isEnabled')
        const rule = await this.client.json<OciEventRule>(this.rulePath(id), {
            method: 'PUT',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({isEnabled}),
        })
        if (!rule?.id) throw new RuntimeError('OCI Events returned no rule after update')
        return this.toResource(rule)
    }

    async delete(id: string): Promise<void> {
        assertRuleId(id)
        await this.client.fetch(this.rulePath(id), {method: 'DELETE'})
    }

    private rulePath(id: string): string {
        return `${API}/rules/${encodeURIComponent(id)}`
    }

    private toResource(rule: OciEventRule): CloudResource {
        if (!rule.id) throw new RuntimeError('OCI Events returned a rule without an id')
        const enabled = typeof rule.isEnabled === 'boolean' ? rule.isEnabled : rule.lifecycleState !== 'INACTIVE'
        const actions = Array.isArray(rule.actions?.actions)
            ? rule.actions.actions.map(normalizeAction)
            : undefined
        return {
            id: rule.id,
            name: rule.displayName || rule.id,
            cloud: this.cloud,
            service: this.service,
            type: 'rule',
            region: this.client.region,
            createdAt: rule.timeCreated ?? null,
            status: rule.lifecycleState ?? (enabled ? 'ACTIVE' : 'INACTIVE'),
            metadata: {
                compartmentId: rule.compartmentId ?? null,
                description: rule.description ?? null,
                condition: rule.condition ?? null,
                isEnabled: enabled,
                lifecycleState: rule.lifecycleState ?? null,
                ...(actions !== undefined ? {actions, actionCount: actions.length} : {}),
                tags: rule.freeformTags ?? {},
            },
        }
    }
}

function normalizeAction(action: OciEventAction): Record<string, unknown> {
    return {
        id: action.id ?? null,
        actionType: action.actionType ?? null,
        isEnabled: action.isEnabled ?? null,
        lifecycleState: action.lifecycleState ?? null,
        ...(action.topicId ? {topicId: action.topicId} : {}),
        ...(action.streamId ? {streamId: action.streamId} : {}),
        ...(action.functionId ? {functionId: action.functionId} : {}),
        ...(action.description ? {description: action.description} : {}),
    }
}

function assertRuleId(id: string): void {
    if (!RULE_OCID_PATTERN.test(id)) throw new ValidationError('An Events rule OCID is required')
}

function parseBoolean(value: unknown, field: string): boolean {
    if (value === true || value === 'true') return true
    if (value === false || value === 'false') return false
    throw new ValidationError(`${field} must be true or false`)
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

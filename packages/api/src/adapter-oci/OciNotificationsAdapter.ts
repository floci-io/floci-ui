import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {ociNotificationsSchema} from '../cloud-spi/snsSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Notifications (`/20181201`) as `sns` resources: topics, and the
 * subscriptions that deliver their messages. Verified against
 * `floci/floci-oci` latest on 2026-12-16:
 *
 *   POST   /topics          {name, compartmentId, description} -> ACTIVE topic, 409 for a taken name
 *   POST   /subscriptions   {topicId, compartmentId, protocol, endpoint} -> PENDING, or ACTIVE for a function
 *   GET    /topics, /subscriptions?compartmentId= -> bare arrays with opc-next-page
 *   DELETE /topics/{id}, /subscriptions/{id} -> 204; deleting a topic deletes its subscriptions
 *
 * Every operation is synchronous. Ids are OCIDs, and the OCID says which kind
 * of resource a row is.
 */

const API = '/20181201'
const TOPIC_NAME_PATTERN = /^[A-Za-z0-9_-]{1,256}$/
const PROTOCOLS = ['HTTPS', 'ORACLE_FUNCTIONS', 'EMAIL'] as const
type Kind = 'topic' | 'subscription'

interface OciTopic {
    topicId?: string
    name?: string
    shortTopicId?: string
    compartmentId?: string
    lifecycleState?: string
    description?: string
    timeCreated?: string
    apiEndpoint?: string
    freeformTags?: Record<string, string>
}

interface OciSubscription {
    id?: string
    topicId?: string
    protocol?: string
    endpoint?: string
    lifecycleState?: string
    compartmentId?: string
    createdTime?: number
    deliverPolicy?: string
    deliveryPolicy?: unknown
    freeformTags?: Record<string, string>
}

export class OciNotificationsAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'sns' as const
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'notifications', 'Notifications')
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociNotificationsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = query.filters?.kind
        if (kind && kind !== 'topic' && kind !== 'subscription') throw new ValidationError('kind must be topic or subscription')
        const topics = await this.client.listAll<OciTopic>(this.collection('topics'))
        const names = topicNames(topics)
        const rows = kind === 'subscription' ? [] : topics.map((topic) => this.topicResource(topic))
        if (kind !== 'topic') {
            const subscriptions = await this.client.listAll<OciSubscription>(this.collection('subscriptions'))
            rows.push(...subscriptions.map((subscription) => this.subscriptionResource(subscription, names)))
        }
        const search = query.search?.trim().toLowerCase()
        return search ? rows.filter((row) => row.name.toLowerCase().includes(search) || row.id.toLowerCase().includes(search)) : rows
    }

    async get(id: string): Promise<CloudResource | null> {
        if (kindOf(id) === 'topic') {
            const topic = await this.client.json<OciTopic>(`${API}/topics/${encodeURIComponent(id)}`, {}, {emptyOnNotFound: true})
            if (!topic) return null
            const resource = this.topicResource(topic)
            const subscriptions = await this.client.listAll<OciSubscription>(`${this.collection('subscriptions')}&topicId=${encodeURIComponent(id)}`)
            resource.metadata.subscriptions = subscriptions.map((subscription) => ({
                id: subscription.id ?? null,
                protocol: subscription.protocol ?? null,
                endpoint: subscription.endpoint ?? null,
                state: subscription.lifecycleState ?? null,
            }))
            resource.metadata.subscriptionCount = subscriptions.length
            return resource
        }
        const subscription = await this.client.json<OciSubscription>(`${API}/subscriptions/${encodeURIComponent(id)}`, {}, {emptyOnNotFound: true})
        if (!subscription) return null
        return this.subscriptionResource(subscription, await this.topicNameFor(subscription.topicId))
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const kind = values.kind === undefined || values.kind === '' ? 'topic' : values.kind
        if (kind !== 'topic' && kind !== 'subscription') throw new ValidationError('kind must be topic or subscription')

        if (kind === 'topic') {
            const name = text(values.name)
            if (!TOPIC_NAME_PATTERN.test(name)) throw new ValidationError('Topic name must be 1-256 letters, numbers, hyphens or underscores')
            const description = text(values.description)
            const topic = await this.post<OciTopic>('topics', {
                name,
                compartmentId: this.client.tenancyId,
                ...(description ? {description} : {}),
            })
            if (!topic?.topicId) throw new RuntimeError('OCI Notifications returned no topic id')
            return this.topicResource(topic)
        }

        const topicId = text(values.topicId)
        if (kindOrNull(topicId) !== 'topic') throw new ValidationError('topicId must be a Notifications topic OCID')
        const protocol = text(values.protocol) || 'HTTPS'
        if (!(PROTOCOLS as readonly string[]).includes(protocol)) throw new ValidationError(`protocol must be one of ${PROTOCOLS.join(', ')}`)
        const endpoint = text(values.endpoint)
        if (!endpoint) throw new ValidationError('endpoint is required')

        const subscription = await this.post<OciSubscription>('subscriptions', {
            topicId,
            compartmentId: this.client.tenancyId,
            protocol,
            endpoint,
        })
        if (!subscription?.id) throw new RuntimeError('OCI Notifications returned no subscription id')
        return this.subscriptionResource(subscription, await this.topicNameFor(topicId))
    }

    /** The topic name only decorates a subscription, so a failed lookup must not fail a call that already succeeded. */
    private async topicNameFor(topicId: string | undefined): Promise<Map<string, string>> {
        if (!topicId) return new Map()
        try {
            const topic = await this.client.json<OciTopic>(`${API}/topics/${encodeURIComponent(topicId)}`, {}, {emptyOnNotFound: true})
            return topicNames(topic ? [topic] : [])
        } catch {
            return new Map()
        }
    }

    async delete(id: string): Promise<void> {
        const collection = kindOf(id) === 'topic' ? 'topics' : 'subscriptions'
        await this.client.fetch(`${API}/${collection}/${encodeURIComponent(id)}`, {method: 'DELETE'})
    }

    private async post<T>(collection: string, body: Record<string, unknown>): Promise<T | null> {
        return this.client.json<T>(`${API}/${collection}`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify(body),
        })
    }

    private collection(name: string): string {
        return `${API}/${name}?compartmentId=${encodeURIComponent(this.client.tenancyId)}`
    }

    private topicResource(topic: OciTopic): CloudResource {
        if (!topic.topicId) throw new RuntimeError('OCI Notifications returned a topic without an id')
        return {
            id: topic.topicId,
            name: topic.name || topic.topicId,
            cloud: this.cloud,
            service: this.service,
            type: 'topic',
            region: this.client.region,
            createdAt: topic.timeCreated ?? null,
            status: topic.lifecycleState ?? null,
            metadata: {
                compartmentId: topic.compartmentId,
                shortTopicId: topic.shortTopicId,
                description: topic.description ?? null,
                apiEndpoint: topic.apiEndpoint,
                protocol: null,
                topicName: null,
                tags: topic.freeformTags ?? {},
            },
        }
    }

    private subscriptionResource(subscription: OciSubscription, names: Map<string, string>): CloudResource {
        if (!subscription.id) throw new RuntimeError('OCI Notifications returned a subscription without an id')
        const topicName = subscription.topicId ? names.get(subscription.topicId) ?? null : null
        return {
            id: subscription.id,
            name: subscription.endpoint || subscription.id,
            cloud: this.cloud,
            service: this.service,
            type: 'subscription',
            region: this.client.region,
            createdAt: epochMillisToIso(subscription.createdTime),
            status: subscription.lifecycleState ?? null,
            metadata: {
                compartmentId: subscription.compartmentId,
                topicId: subscription.topicId ?? null,
                // The delete order puts a child before its parent.
                parentId: subscription.topicId ?? null,
                topicName,
                protocol: subscription.protocol ?? null,
                endpoint: subscription.endpoint ?? null,
                tags: subscription.freeformTags ?? {},
            },
        }
    }
}

function kindOrNull(id: string): Kind | null {
    if (id.startsWith('ocid1.onstopic.')) return 'topic'
    if (id.startsWith('ocid1.onssubscription.')) return 'subscription'
    return null
}

function kindOf(id: string): Kind {
    const kind = kindOrNull(id)
    if (!kind) throw new ValidationError('A Notifications topic or subscription OCID is required')
    return kind
}

function topicNames(topics: OciTopic[]): Map<string, string> {
    return new Map(topics.filter((topic) => topic.topicId && topic.name).map((topic) => [topic.topicId as string, topic.name as string]))
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function epochMillisToIso(value: number | undefined): string | null {
    return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : null
}

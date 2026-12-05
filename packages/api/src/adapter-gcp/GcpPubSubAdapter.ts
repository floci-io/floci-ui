import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {gcpMessagingSchema} from '../cloud-spi/messagingSchema'
import {gcp, type GcpRuntimeClient} from '../gcp'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    QueueMessage,
    ResourceQuery,
    SendQueueMessageResult,
    ServiceSchema,
} from '../cloud-spi/types'

/**
 * Pub/Sub topics as `messaging` resources. Verified against `floci/floci-gcp`
 * 0.5.0, which mirrors the public Pub/Sub v1 REST API:
 *
 *   GET    /v1/projects/{project}/topics
 *   PUT    /v1/projects/{project}/topics/{topic}   (create — not POST)
 *   GET    /v1/projects/{project}/topics/{topic}
 *   DELETE /v1/projects/{project}/topics/{topic}
 *
 * Topics are addressed by the fully qualified `projects/{p}/topics/{id}` path;
 * the console uses the short id and rebuilds the path per call.
 *
 * Messages: a send publishes to the topic. A topic holds no messages of its own,
 * so a receive pulls from the topic's existing subscriptions (each keeps its own
 * copy), and a delete acknowledges the message on the subscription it came from.
 * A pulled message stays hidden for the subscription's ack deadline.
 *
 *   POST /v1/projects/{project}/topics/{topic}:publish
 *   GET  /v1/projects/{project}/subscriptions
 *   POST /v1/projects/{project}/subscriptions/{subscription}:pull
 *   POST /v1/projects/{project}/subscriptions/{subscription}:acknowledge
 */

interface PubSubTopic {
    name?: string
    labels?: Record<string, string>
    kmsKeyName?: string
    messageRetentionDuration?: string
}

interface PubSubTopicList {
    topics?: PubSubTopic[]
}

interface PubSubSubscriptionList {
    subscriptions?: Array<{name?: string; topic?: string}>
    nextPageToken?: string
}

interface PubSubPullResponse {
    receivedMessages?: Array<{
        ackId?: string
        message?: {messageId?: string; data?: string; attributes?: Record<string, string>; publishTime?: string; orderingKey?: string}
    }>
}

export class GcpPubSubAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'messaging' as const

    constructor(private readonly client: GcpRuntimeClient = gcp) {}

    schema(): ServiceSchema {
        return gcpMessagingSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const body = await this.client.json<PubSubTopicList>(this.topicsPath())
        return filterBySearch((body?.topics ?? []).map(toResource), query.search)
    }

    async get(id: string): Promise<CloudResource | null> {
        const topic = await this.client.json<PubSubTopic>(
            `${this.topicsPath()}/${encodeURIComponent(id)}`,
            {method: 'GET'},
            {emptyOnNotFound: true},
        )
        return topic ? toResource(topic) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = stringValue(input.values.topicName ?? input.values.name)
        if (!name) throw new ValidationError('topicName is required')
        if (!isValidTopicName(name)) {
            throw new ValidationError(
                'Use a valid Pub/Sub topic name: 3-255 characters starting with a letter, using letters, numbers, or - _ . ~ + %',
            )
        }

        // Pub/Sub creates with PUT on the resource path, not POST to a collection.
        const topic = await this.client.json<PubSubTopic>(`${this.topicsPath()}/${encodeURIComponent(name)}`, {
            method: 'PUT',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({}),
        })

        return toResource(topic ?? {name: `${this.projectPrefix()}/topics/${name}`})
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(`${this.topicsPath()}/${encodeURIComponent(id)}`, {method: 'DELETE'})
    }

    async sendMessage(id: string, body: string, attributes?: Record<string, string>): Promise<SendQueueMessageResult> {
        const published = await this.client.json<{messageIds?: string[]}>(`${this.topicsPath()}/${encodeURIComponent(id)}:publish`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                messages: [{
                    data: Buffer.from(body, 'utf8').toString('base64'),
                    ...(attributes && Object.keys(attributes).length > 0 ? {attributes} : {}),
                }],
            }),
        })
        const messageId = published?.messageIds?.[0]
        if (!messageId) throw new RuntimeError(`Publishing to ${id} answered no message id`)
        return {messageId}
    }

    async receiveMessages(id: string, maxMessages = 10): Promise<QueueMessage[]> {
        const subscriptions = await this.subscriptionsOf(id)
        if (subscriptions.length === 0) {
            throw new ValidationError(`Topic ${id} has no subscription to receive from; create one for it first`)
        }
        const received: QueueMessage[] = []
        for (const subscription of subscriptions) {
            if (received.length >= maxMessages) break
            const pulled = await this.client.json<PubSubPullResponse>(`${this.subscriptionsPath()}/${encodeURIComponent(subscription)}:pull`, {
                method: 'POST',
                headers: {'content-type': 'application/json'},
                // Without returnImmediately a pull on an empty subscription waits for a message, and the ack
                // deadline of what earlier subscriptions answered runs while it does.
                body: JSON.stringify({maxMessages: maxMessages - received.length, returnImmediately: true}),
            })
            for (const item of pulled?.receivedMessages ?? []) {
                if (!item.ackId || !item.message) continue
                received.push({
                    messageId: item.message.messageId ?? '',
                    body: Buffer.from(item.message.data ?? '', 'base64').toString('utf8'),
                    // Acknowledging needs the subscription as well as the ack id.
                    receiptHandle: `${subscription}:${item.ackId}`,
                    attributes: {
                        Subscription: subscription,
                        ...(item.message.publishTime ? {PublishTime: item.message.publishTime} : {}),
                        ...(item.message.orderingKey ? {OrderingKey: item.message.orderingKey} : {}),
                    },
                    ...(item.message.attributes && Object.keys(item.message.attributes).length > 0
                        ? {messageAttributes: Object.fromEntries(Object.entries(item.message.attributes)
                            .map(([key, value]) => [key, {dataType: 'String', value}]))}
                        : {}),
                })
            }
        }
        return received
    }

    /** Acknowledges the message on the subscription it was pulled from. */
    async deleteMessage(id: string, receiptHandle: string): Promise<void> {
        const separator = receiptHandle.indexOf(':')
        if (separator <= 0 || separator === receiptHandle.length - 1) {
            throw new ValidationError('The receipt handle is not one this topic answered')
        }
        const subscription = receiptHandle.slice(0, separator)
        if (!(await this.subscriptionsOf(id)).includes(subscription)) {
            throw new ValidationError(`The receipt handle comes from ${subscription}, which is not a subscription of topic ${id}`)
        }
        await this.client.json(`${this.subscriptionsPath()}/${encodeURIComponent(subscription)}:acknowledge`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({ackIds: [receiptHandle.slice(separator + 1)]}),
        })
    }

    /** The short ids of the subscriptions attached to a topic. */
    private async subscriptionsOf(topicId: string): Promise<string[]> {
        const topic = `${this.projectPrefix()}/topics/${topicId}`
        const names: string[] = []
        const seen = new Set<string>()
        let pageToken: string | undefined
        do {
            const query = pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ''
            const page = await this.client.json<PubSubSubscriptionList>(`${this.subscriptionsPath()}${query}`)
            for (const subscription of page?.subscriptions ?? []) {
                if (subscription.topic === topic && subscription.name) names.push(subscription.name.split('/').pop() ?? subscription.name)
            }
            pageToken = page?.nextPageToken
            if (pageToken && seen.has(pageToken)) throw new RuntimeError('Pub/Sub repeated a subscription page token')
            if (pageToken) seen.add(pageToken)
        } while (pageToken)
        return names
    }

    private subscriptionsPath(): string {
        return `/v1/projects/${encodeURIComponent(this.client.project)}/subscriptions`
    }

    private projectPrefix(): string {
        return `projects/${this.client.project}`
    }

    private topicsPath(): string {
        return `/v1/projects/${encodeURIComponent(this.client.project)}/topics`
    }
}

function toResource(topic: PubSubTopic): CloudResource {
    const path = topic.name ?? ''
    const name = path.split('/').pop() ?? path

    return {
        id: name,
        name,
        cloud: 'gcp',
        service: 'messaging',
        type: 'topic',
        region: null,
        createdAt: null,
        metadata: {
            provider: 'gcp',
            messagingService: 'pubsub',
            resourcePath: path,
            labels: topic.labels,
            kmsKeyName: topic.kmsKeyName,
            messageRetentionDuration: topic.messageRetentionDuration,
        },
    }
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function filterBySearch(resources: CloudResource[], search?: string): CloudResource[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return resources
    return resources.filter((resource) => resource.name.toLowerCase().includes(normalized))
}

function isValidTopicName(value: string): boolean {
    return /^[A-Za-z][A-Za-z0-9\-_.~+%]{2,254}$/.test(value)
}

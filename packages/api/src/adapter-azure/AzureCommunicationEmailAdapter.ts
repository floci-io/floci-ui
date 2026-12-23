import {azure, type AzureRuntimeClient} from '../azure'
import {azureCommunicationEmailSchema} from '../cloud-spi/emailSchema'
import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

const API_VERSION = '2023-03-31'

interface EmailAddress {
    address?: string | null
}

interface CapturedSummary {
    operationId?: string
    messageId?: string
    status?: string
    sentAt?: string
    senderAddress?: string
    subject?: string
    toCount?: number
}

interface CapturedMessage extends CapturedSummary {
    request?: {
        senderAddress?: string
        content?: {subject?: string; plainText?: string | null; html?: string | null}
        recipients?: {to?: EmailAddress[] | null; cc?: EmailAddress[] | null; bcc?: EmailAddress[] | null}
        replyTo?: EmailAddress[] | null
        attachments?: unknown[] | null
    }
}

/**
 * Adapts the Floci-AZ Communication Services Email inspection mailbox. Messages
 * are captured, never delivered; the console sends through the same ACS data
 * plane the SDK uses, so a message sent here is what an application would send.
 */
export class AzureCommunicationEmailAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'email' as const

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureCommunicationEmailSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const body = await this.json<{value?: CapturedSummary[]}>('/emailMessages')
        if (!body || !Array.isArray(body.value)) throw new RuntimeError('Floci-AZ email mailbox response did not contain messages')

        const search = query.search?.trim().toLowerCase()
        return body.value
            .map((summary) => summaryToResource(summary))
            .filter((resource) => !search || [resource.name, stringValue(resource.metadata.source)].join(' ').toLowerCase().includes(search))
            .sort(newestFirst)
    }

    async get(id: string): Promise<CloudResource | null> {
        const response = await this.client.fetch(`/emailMessages/${encodeURIComponent(id)}`, {method: 'GET'},
            {emptyOnNotFound: true, includeStorageApiVersion: false})
        if (!response) return null
        return messageToResource(await response.json() as CapturedMessage)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values ?? {}
        const senderAddress = text(values.senderAddress)
        const subject = text(values.subject)
        const plainText = text(values.plainText)
        const to = text(values.to).split(/[,;\s]+/).filter(Boolean)
        if (!senderAddress) throw new ValidationError('senderAddress is required')
        if (to.length === 0) throw new ValidationError('At least one recipient is required')
        if (!subject) throw new ValidationError('subject is required')
        if (!plainText) throw new ValidationError('plainText is required')
        for (const address of [senderAddress, ...to]) {
            if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw new ValidationError(`${address} is not a valid email address`)
        }

        const response = await this.client.fetch(`/emails:send?api-version=${API_VERSION}`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                senderAddress,
                content: {subject, plainText},
                recipients: {to: to.map((address) => ({address}))},
            }),
        }, {includeStorageApiVersion: false})
        const operationId = (await response?.json() as {id?: string} | undefined)?.id
        if (!operationId) throw new RuntimeError('Floci-AZ did not return an operation id for the sent email')
        return (await this.get(operationId)) ?? summaryToResource({operationId, senderAddress, subject, toCount: to.length})
    }

    async delete(_id: string): Promise<void> {
        throw new NotSupportedError('Deleting individual captured emails is not supported by Floci-AZ')
    }

    async clearEmailInbox(): Promise<void> {
        await this.client.fetch('/emailMessages', {method: 'DELETE'}, {includeStorageApiVersion: false})
    }

    private async json<T>(path: string): Promise<T | null> {
        const response = await this.client.fetch(path, {method: 'GET'}, {includeStorageApiVersion: false})
        if (!response) return null
        try {
            return await response.json() as T
        } catch (error) {
            throw new RuntimeError('Floci-AZ email mailbox returned invalid JSON', {cause: error})
        }
    }
}

function summaryToResource(summary: CapturedSummary): CloudResource {
    return {
        id: summary.operationId ?? '',
        name: summary.subject?.trim() || '(no subject)',
        cloud: 'azure',
        service: 'email',
        type: 'email',
        region: null,
        createdAt: summary.sentAt ?? null,
        status: summary.status?.toLowerCase() ?? 'captured',
        metadata: {
            provider: 'azure',
            emailService: 'communication',
            messageId: summary.messageId ?? null,
            source: summary.senderAddress ?? null,
            toCount: summary.toCount ?? null,
        },
    }
}

function messageToResource(message: CapturedMessage): CloudResource {
    const resource = summaryToResource({
        ...message,
        senderAddress: message.senderAddress ?? message.request?.senderAddress,
        subject: message.subject ?? message.request?.content?.subject,
    })
    const request = message.request
    const to = addresses(request?.recipients?.to)
    return {
        ...resource,
        metadata: {
            ...resource.metadata,
            toCount: resource.metadata.toCount ?? to.length,
            toAddresses: to,
            ccAddresses: addresses(request?.recipients?.cc),
            bccAddresses: addresses(request?.recipients?.bcc),
            replyToAddresses: addresses(request?.replyTo),
            textBody: request?.content?.plainText ?? null,
            htmlBody: request?.content?.html ?? null,
            rawData: null,
            attachmentCount: request?.attachments?.length ?? 0,
            messageType: 'acs',
        },
    }
}

function addresses(values?: EmailAddress[] | null): string[] {
    return (values ?? []).flatMap((entry) => entry.address ? [entry.address] : [])
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value : ''
}

function newestFirst(left: CloudResource, right: CloudResource): number {
    const a = instant(left.createdAt)
    const b = instant(right.createdAt)
    if (a.milliseconds !== b.milliseconds) return b.milliseconds - a.milliseconds
    return a.nanoseconds === b.nanoseconds ? 0 : b.nanoseconds - a.nanoseconds
}

/** Date.parse keeps milliseconds only; Floci-AZ stamps nanoseconds, which orders messages sent in the same millisecond. */
function instant(timestamp: string | null): {milliseconds: number; nanoseconds: number} {
    const milliseconds = Date.parse(timestamp ?? '')
    if (Number.isNaN(milliseconds)) return {milliseconds: 0, nanoseconds: 0}
    const fraction = timestamp?.match(/\.(\d+)/)?.[1] ?? ''
    return {milliseconds, nanoseconds: Number(fraction.slice(3, 9).padEnd(6, '0'))}
}

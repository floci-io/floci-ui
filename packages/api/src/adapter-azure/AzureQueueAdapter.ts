import {SaxesParser} from 'saxes'
import {ConflictError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {azureQueueSchema} from '../cloud-spi/queueSchema'
import type {AzureRuntimeClient} from '../azure'
import {azureQueueStorage} from '../azureSharedKey'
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
 * Get Messages hides what it returns for at least a second. One second keeps a
 * receive close to the console's SQS peek: the message is back almost at once,
 * and its pop receipt still deletes it until someone receives it again.
 */
const RECEIVE_VISIBILITY_SECONDS = 1

export class AzureQueueAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'queue' as const

    constructor(private readonly client: AzureRuntimeClient = azureQueueStorage) {}

    schema(): ServiceSchema {
        return azureQueueSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const names: string[] = []
        const seenMarkers = new Set<string>()
        let marker: string | null = null
        while (true) {
            const params = new URLSearchParams({comp: 'list'})
            if (marker) params.set('marker', marker)
            const response = await this.client.fetch(`${accountPath(this.client)}?${params}`, {method: 'GET'})
            if (!response) throw new RuntimeError('Azure Queue Storage list returned no response')

            const result = parseQueuePage(await response.text())
            names.push(...result.names)
            if (!result.nextMarker) {
                const search = query.search?.trim().toLowerCase()
                return names.filter((name) => !search || name.toLowerCase().includes(search))
                    .map((name) => toResource(name))
            }
            if (seenMarkers.has(result.nextMarker)) throw new RuntimeError('Azure Queue Storage repeated a list marker')
            seenMarkers.add(result.nextMarker)
            marker = result.nextMarker
        }
    }

    async get(id: string): Promise<CloudResource | null> {
        const response = await this.client.fetch(`${queuePath(this.client, id)}?comp=metadata`,
            {method: 'GET'}, {emptyOnNotFound: true})
        if (!response) return null

        const rawCount = response.headers.get('x-ms-approximate-messages-count')
        const count = rawCount === null || rawCount.trim() === '' ? null : Number(rawCount)
        return toResource(id, Number.isFinite(count) ? count : null)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = typeof input.values?.queueName === 'string' ? input.values.queueName.trim() : ''
        if (!name) throw new ValidationError('queueName is required')
        if (!isValidQueueName(name)) {
            throw new ValidationError('Use a valid Azure queue name: 3-63 lowercase letters, numbers, or single hyphens.')
        }

        const response = await this.client.fetch(queuePath(this.client, name), {method: 'PUT'})
        if (response?.status === 204) throw new ConflictError(`Queue ${name} already exists`)
        return toResource(name)
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(queuePath(this.client, id), {method: 'DELETE'})
    }

    async sendMessage(id: string, body: string, attributes?: Record<string, string>): Promise<SendQueueMessageResult> {
        if (attributes && Object.keys(attributes).length > 0) {
            throw new ValidationError('Azure Queue Storage messages carry no attributes')
        }
        const response = await this.client.fetch(`${queuePath(this.client, id)}/messages`, {
            method: 'POST',
            headers: {'content-type': 'application/xml'},
            body: `<QueueMessage><MessageText>${escapeXml(body)}</MessageText></QueueMessage>`,
        })
        if (!response) throw new RuntimeError('Azure Queue Storage Put Message returned no response')
        const [sent] = parseMessageList(await response.text())
        if (!sent?.messageId) throw new RuntimeError('Azure Queue Storage Put Message answered no message id')
        return {messageId: sent.messageId}
    }

    async receiveMessages(id: string, maxMessages = 10): Promise<QueueMessage[]> {
        const params = new URLSearchParams({
            numofmessages: String(Math.min(Math.max(maxMessages, 1), 32)),
            visibilitytimeout: String(RECEIVE_VISIBILITY_SECONDS),
        })
        const response = await this.client.fetch(`${queuePath(this.client, id)}/messages?${params}`, {method: 'GET'})
        if (!response) throw new RuntimeError('Azure Queue Storage Get Messages returned no response')
        return parseMessageList(await response.text()).map((message) => ({
            messageId: message.messageId,
            body: message.text,
            // Delete Message needs the id and the pop receipt, so the handle carries both.
            receiptHandle: `${message.messageId}:${message.popReceipt}`,
            attributes: {
                ...(message.dequeueCount ? {DequeueCount: message.dequeueCount} : {}),
                ...(message.insertionTime ? {InsertionTime: message.insertionTime} : {}),
                ...(message.expirationTime ? {ExpirationTime: message.expirationTime} : {}),
            },
        }))
    }

    async deleteMessage(id: string, receiptHandle: string): Promise<void> {
        const separator = receiptHandle.indexOf(':')
        if (separator <= 0 || separator === receiptHandle.length - 1) {
            throw new ValidationError('The receipt handle is not one this queue answered')
        }
        const messageId = receiptHandle.slice(0, separator)
        const popReceipt = receiptHandle.slice(separator + 1)
        await this.client.fetch(
            `${queuePath(this.client, id)}/messages/${encodeURIComponent(messageId)}?popreceipt=${encodeURIComponent(popReceipt)}`,
            {method: 'DELETE'},
        )
    }

    /** Clear Messages. */
    async purgeQueue(id: string): Promise<void> {
        await this.client.fetch(`${queuePath(this.client, id)}/messages`, {method: 'DELETE'})
    }

    async health(): Promise<void> {
        await this.client.fetch(`${accountPath(this.client)}?comp=list&maxresults=1`, {method: 'GET'})
    }
}

function escapeXml(text: string): string {
    // An XML reader turns a raw \r (and \r\n) into \n, so a carriage return goes as a character reference.
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;')
}

interface ListedMessage {
    messageId: string
    popReceipt: string
    text: string
    dequeueCount: string
    insertionTime: string
    expirationTime: string
}

const MESSAGE_FIELDS: Record<string, keyof ListedMessage> = {
    MessageId: 'messageId',
    PopReceipt: 'popReceipt',
    MessageText: 'text',
    DequeueCount: 'dequeueCount',
    InsertionTime: 'insertionTime',
    ExpirationTime: 'expirationTime',
}

function parseMessageList(xml: string): ListedMessage[] {
    const messages: ListedMessage[] = []
    const stack: string[] = []
    let current: ListedMessage | null = null
    let sawRoot = false
    const parser = new SaxesParser({xmlns: true})

    parser.on('opentag', (tag) => {
        if (stack.length === 0) {
            if (tag.local !== 'QueueMessagesList') throw new RuntimeError('Invalid Azure queue message response')
            sawRoot = true
        }
        stack.push(tag.local)
        if (stack.join('/') === 'QueueMessagesList/QueueMessage') {
            current = {messageId: '', popReceipt: '', text: '', dequeueCount: '', insertionTime: '', expirationTime: ''}
        }
    })
    parser.on('text', (text) => {
        const field = stack.length === 3 && stack[1] === 'QueueMessage' ? MESSAGE_FIELDS[stack[2]] : undefined
        if (field && current) current[field] += text
    })
    parser.on('closetag', () => {
        if (stack.join('/') === 'QueueMessagesList/QueueMessage' && current) {
            messages.push(current)
            current = null
        }
        stack.pop()
    })

    try {
        parser.write(xml).close()
    } catch (error) {
        if (error instanceof RuntimeError) throw error
        throw new RuntimeError('Invalid Azure queue message XML', {cause: error})
    }
    if (!sawRoot) throw new RuntimeError('Invalid Azure queue message response')
    return messages
}

function accountPath(client: AzureRuntimeClient): string {
    return `/${encodeURIComponent(client.accountName)}-queue`
}

function queuePath(client: AzureRuntimeClient, name: string): string {
    return `${accountPath(client)}/${encodeURIComponent(name)}`
}

function toResource(name: string, approximateMessages: number | null = null): CloudResource {
    return {
        id: name,
        name,
        cloud: 'azure',
        service: 'queue',
        type: 'queue',
        region: null,
        createdAt: null,
        metadata: {provider: 'azure', storageService: 'queue', approximateMessages},
    }
}

function isValidQueueName(name: string): boolean {
    return /^[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]$/.test(name)
}

function parseQueuePage(xml: string): {names: string[]; nextMarker: string | null} {
    const names: string[] = []
    const stack: string[] = []
    let name = ''
    let nextMarker = ''
    let sawRoot = false
    const parser = new SaxesParser({xmlns: true})

    parser.on('opentag', (tag) => {
        if (stack.length === 0) {
            if (tag.local !== 'EnumerationResults') throw new RuntimeError('Invalid Azure queue list response')
            sawRoot = true
        }
        stack.push(tag.local)
        if (stack.join('/') === 'EnumerationResults/Queues/Queue') name = ''
    })
    parser.on('text', (text) => {
        if (stack.join('/') === 'EnumerationResults/Queues/Queue/Name') name += text
        if (stack.join('/') === 'EnumerationResults/NextMarker') nextMarker += text
    })
    parser.on('closetag', () => {
        if (stack.join('/') === 'EnumerationResults/Queues/Queue') {
            if (!name) throw new RuntimeError('Azure queue list contained a queue without a name')
            names.push(name)
        }
        stack.pop()
    })

    try {
        parser.write(xml).close()
    } catch (error) {
        if (error instanceof RuntimeError) throw error
        throw new RuntimeError('Invalid Azure queue list XML', {cause: error})
    }
    if (!sawRoot) throw new RuntimeError('Invalid Azure queue list response')
    return {names, nextMarker: nextMarker.trim() || null}
}

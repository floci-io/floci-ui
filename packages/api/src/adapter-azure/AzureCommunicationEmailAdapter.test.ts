import {describe, expect, test} from 'bun:test'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'
import type {AzureRuntimeClient, AzureRuntimeFetchOptions} from '../azure'
import {AzureCommunicationEmailAdapter} from './AzureCommunicationEmailAdapter'

interface Call {
    path: string
    init: RequestInit
    options?: AzureRuntimeFetchOptions
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}})
}

function fakeClient(respond: (call: Call) => Response | null) {
    const calls: Call[] = []
    const client: AzureRuntimeClient = {
        endpoint: 'http://floci-az.test',
        accountName: 'devstoreaccount1',
        async fetch(path, init, options) {
            const call = {path, init, options}
            calls.push(call)
            return respond(call)
        },
    }
    return {client, calls}
}

const detail = {
    operationId: 'op-1', messageId: 'm-1', status: 'Succeeded', sentAt: '2026-12-23T01:57:05.649072336Z',
    request: {
        senderAddress: 'DoNotReply@example.com',
        content: {subject: 'Hello', plainText: 'Hi!', html: '<b>Hi</b>'},
        recipients: {to: [{address: 'dev@example.com'}], cc: [{address: 'cc@example.com'}], bcc: null},
        replyTo: [{address: 'r@example.com'}],
        attachments: null,
    },
}

describe('AzureCommunicationEmailAdapter', () => {
    test('lists captured messages newest first and filters by search', async () => {
        const {client} = fakeClient(() => json({count: 2, value: [
            {operationId: 'old', status: 'Succeeded', sentAt: '2026-12-01T00:00:00Z', senderAddress: 'a@example.com', subject: 'Old', toCount: 1},
            {operationId: 'new', status: 'Succeeded', sentAt: '2026-12-02T00:00:00Z', senderAddress: 'b@example.com', subject: 'New', toCount: 2},
        ]}))
        const adapter = new AzureCommunicationEmailAdapter(client)

        const all = await adapter.list()
        expect(all.map((entry) => entry.id)).toEqual(['new', 'old'])
        expect(all[0]).toMatchObject({name: 'New', status: 'succeeded', metadata: {source: 'b@example.com', toCount: 2}})
        expect((await adapter.list({search: 'B@EXAMPLE'})).map((entry) => entry.id)).toEqual(['new'])
    })

    test('orders messages sent in the same millisecond by their nanoseconds', async () => {
        const {client} = fakeClient(() => json({count: 2, value: [
            {operationId: 'first', sentAt: '2026-12-23T01:57:05.649072100Z', subject: 'First'},
            {operationId: 'second', sentAt: '2026-12-23T01:57:05.649072900Z', subject: 'Second'},
        ]}))
        expect((await new AzureCommunicationEmailAdapter(client).list()).map((entry) => entry.id)).toEqual(['second', 'first'])
    })

    test('lists an empty mailbox', async () => {
        const {client} = fakeClient(() => json({count: 0, value: []}))
        expect(await new AzureCommunicationEmailAdapter(client).list()).toEqual([])
    })

    test('inspects a message with recipients and bodies, and returns null when missing', async () => {
        const {client, calls} = fakeClient(({path}) => path.endsWith('/op-1') ? json(detail) : null)
        const adapter = new AzureCommunicationEmailAdapter(client)

        const message = await adapter.get('op-1')
        expect(message).toMatchObject({
            id: 'op-1', name: 'Hello',
            metadata: {
                source: 'DoNotReply@example.com', toAddresses: ['dev@example.com'], ccAddresses: ['cc@example.com'],
                bccAddresses: [], replyToAddresses: ['r@example.com'], textBody: 'Hi!', htmlBody: '<b>Hi</b>',
            },
        })
        expect(await adapter.get('nope')).toBeNull()
        expect(calls[0].options).toMatchObject({emptyOnNotFound: true, includeStorageApiVersion: false})
    })

    test('sends through the ACS data plane and returns the captured message', async () => {
        const {client, calls} = fakeClient(({path}) => path.startsWith('/emails:send')
            ? json({id: 'op-1', status: 'Running', error: null}, 202)
            : json(detail))
        const adapter = new AzureCommunicationEmailAdapter(client)

        const created = await adapter.create({values: {
            senderAddress: 'DoNotReply@example.com', to: 'dev@example.com, other@example.com', subject: 'Hello', plainText: 'Hi!',
        }})

        expect(created.id).toBe('op-1')
        expect(calls[0].path).toBe('/emails:send?api-version=2023-03-31')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({
            senderAddress: 'DoNotReply@example.com',
            content: {subject: 'Hello', plainText: 'Hi!'},
            recipients: {to: [{address: 'dev@example.com'}, {address: 'other@example.com'}]},
        })
    })

    test('rejects an invalid send before calling the runtime', async () => {
        const {client, calls} = fakeClient(() => json({}))
        const adapter = new AzureCommunicationEmailAdapter(client)
        const valid = {senderAddress: 'a@example.com', to: 'b@example.com', subject: 'S', plainText: 'T'}

        for (const bad of [{senderAddress: ''}, {to: ''}, {subject: ''}, {plainText: ''}, {to: 'not-an-address'}]) {
            await expect(adapter.create({values: {...valid, ...bad}})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('clears the mailbox and refuses deleting a single message', async () => {
        const {client, calls} = fakeClient(() => new Response(null, {status: 200}))
        const adapter = new AzureCommunicationEmailAdapter(client)

        await adapter.clearEmailInbox()
        expect(calls[0]).toMatchObject({path: '/emailMessages', init: {method: 'DELETE'}})
        await expect(adapter.delete('op-1')).rejects.toBeInstanceOf(NotSupportedError)
    })
})

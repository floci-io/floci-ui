import {afterEach, describe, expect, test} from 'bun:test'
import {createHmac} from 'node:crypto'
import {AZURE_DEVELOPMENT_ACCOUNT_KEY, AzureRestRuntimeClient, azureAccountKey} from './azure'
import {
    AzureSharedKeyRuntimeClient,
    signedHeaders,
    stringToSign,
    type SharedKeyRequest,
} from './azureSharedKey'
import {AzureQueueAdapter} from './adapter-azure/AzureQueueAdapter'
import {AzureStorageAdapter} from './adapter-azure/AzureStorageAdapter'
import {AzureTableAdapter} from './adapter-azure/AzureTableAdapter'
import {ValidationError} from './cloud-spi/errors'

const ENDPOINT = 'http://localhost:4577'
const ACCOUNT = 'devstoreaccount1'
const DATE = new Date('2026-12-09T10:00:00Z')
const HTTP_DATE = 'Wed, 09 Dec 2026 10:00:00 GMT'
const originalFetch = globalThis.fetch
const originalKey = process.env.FLOCI_AZURE_ACCOUNT_KEY

afterEach(() => {
    globalThis.fetch = originalFetch
    restoreKey()
})

function restoreKey() {
    if (originalKey === undefined) {
        delete process.env.FLOCI_AZURE_ACCOUNT_KEY
        return
    }
    process.env.FLOCI_AZURE_ACCOUNT_KEY = originalKey
}

function request(overrides: Partial<SharedKeyRequest> & {path: string}): SharedKeyRequest {
    const {path, ...rest} = overrides
    return {
        service: 'blob',
        method: 'GET',
        url: new URL(`${ENDPOINT}${path}`),
        headers: new Headers({'x-ms-date': HTTP_DATE, 'x-ms-version': '2021-12-02'}),
        body: undefined,
        accountName: ACCOUNT,
        accountKey: AZURE_DEVELOPMENT_ACCOUNT_KEY,
        date: DATE,
        ...rest,
    }
}

function hmac(key: string, value: string): string {
    return createHmac('sha256', Buffer.from(key, 'base64')).update(value, 'utf8').digest('base64')
}

function stubFetch() {
    const calls: Array<{url: string; headers: Headers}> = []
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({url: String(url), headers: new Headers(init?.headers)})
        return new Response('<EnumerationResults/>', {status: 200})
    }) as unknown as typeof fetch
    return calls
}

describe('stringToSign', () => {
    test('blob: every standard header slot, the x-ms headers sorted, then the resource and its query', () => {
        const headers = new Headers({
            'x-ms-date': HTTP_DATE,
            'x-ms-version': '2021-12-02',
            'x-ms-blob-type': 'BlockBlob',
            'content-type': 'image/png',
        })

        const value = stringToSign(request({
            method: 'put',
            path: `/${ACCOUNT}/photos/a%20b.png`,
            headers,
            body: new Uint8Array([1, 2, 3]),
        }))

        expect(value).toBe([
            'PUT', '', '', '3', '', 'image/png', '', '', '', '', '', '',
            `x-ms-blob-type:BlockBlob\nx-ms-date:${HTTP_DATE}\nx-ms-version:2021-12-02\n`
            + `/${ACCOUNT}/${ACCOUNT}/photos/a%20b.png`,
        ].join('\n'))
    })

    test('queue: query names lowercased and sorted, values decoded', () => {
        const value = stringToSign(request({
            service: 'queue',
            path: `/${ACCOUNT}-queue/orders/messages?visibilitytimeout=1&NumOfMessages=5&comp=x%2Fy`,
        }))

        expect(value.endsWith(
            `/${ACCOUNT}/${ACCOUNT}-queue/orders/messages\ncomp:x/y\nnumofmessages:5\nvisibilitytimeout:1`,
        )).toBe(true)
    })

    test('an empty or absent body signs an empty Content-Length', () => {
        const absent = stringToSign(request({method: 'DELETE', path: `/${ACCOUNT}/photos`}))
        const empty = stringToSign(request({method: 'PUT', path: `/${ACCOUNT}/photos`, body: ''}))

        expect(absent.split('\n')[3]).toBe('')
        expect(empty.split('\n')[3]).toBe('')
    })

    test('a string body counts its UTF-8 bytes', () => {
        const value = stringToSign(request({method: 'POST', path: `/${ACCOUNT}-queue/q/messages`, body: 'é€'}))

        expect(value.split('\n')[3]).toBe('5')
    })

    test('table: verb, Content-MD5, Content-Type, x-ms-date and the resource with comp alone', () => {
        const headers = new Headers({'x-ms-date': HTTP_DATE, 'content-type': 'application/json', 'x-ms-version': 'v'})

        const value = stringToSign(request({
            service: 'table',
            method: 'POST',
            path: `/${ACCOUNT}-table/Tables?NextTableName=abc&comp=list`,
            headers,
        }))

        expect(value).toBe(`POST\n\napplication/json\n${HTTP_DATE}\n/${ACCOUNT}/${ACCOUNT}-table/Tables?comp=list`)
    })

    test('table: no comp, no suffix', () => {
        const value = stringToSign(request({service: 'table', method: 'DELETE', path: `/${ACCOUNT}-table/Tables('t1')`}))

        expect(value).toBe(`DELETE\n\n\n${HTTP_DATE}\n/${ACCOUNT}/${ACCOUNT}-table/Tables('t1')`)
    })

    test('a streamed body cannot be signed', () => {
        expect(() => stringToSign(request({
            method: 'PUT',
            path: `/${ACCOUNT}/c/b`,
            body: new ReadableStream(),
        }))).toThrow(ValidationError)
    })
})

describe('signedHeaders', () => {
    test('adds the date, the version and a SharedKey signature over the string to sign', () => {
        const headers = signedHeaders(request({path: `/${ACCOUNT}?comp=list`, headers: new Headers()}))

        expect(headers['x-ms-date']).toBe(HTTP_DATE)
        expect(headers['x-ms-version']).toBe('2021-12-02')
        const expected = stringToSign(request({path: `/${ACCOUNT}?comp=list`, headers: new Headers(headers)}))
        expect(headers.authorization).toBe(`SharedKey ${ACCOUNT}:${hmac(AZURE_DEVELOPMENT_ACCOUNT_KEY, expected)}`)
    })

    test('names the Content-Type fetch would add to a string body, so the signature covers it', () => {
        const headers = signedHeaders(request({method: 'POST', path: `/${ACCOUNT}/c`, headers: new Headers(), body: 'x'}))

        expect(headers['content-type']).toBe('text/plain;charset=UTF-8')
    })

    test('keeps a Content-Type the caller set', () => {
        const headers = signedHeaders(request({
            method: 'POST',
            path: `/${ACCOUNT}/c`,
            headers: new Headers({'content-type': 'application/xml'}),
            body: '<x/>',
        }))

        expect(headers['content-type']).toBe('application/xml')
    })

    test('takes the Content-Type of a Blob body', () => {
        const headers = signedHeaders(request({
            method: 'PUT',
            path: `/${ACCOUNT}/c/b`,
            headers: new Headers(),
            body: new Blob(['abc'], {type: 'text/csv'}),
        }))

        expect(headers['content-type']).toBe('text/csv')
    })

    test('another key gives another signature', () => {
        const otherKey = Buffer.from('another key').toString('base64')

        const dev = signedHeaders(request({path: `/${ACCOUNT}`, headers: new Headers()}))
        const other = signedHeaders(request({path: `/${ACCOUNT}`, headers: new Headers(), accountKey: otherKey}))

        expect(other.authorization).not.toBe(dev.authorization)
    })
})

describe('AzureSharedKeyRuntimeClient', () => {
    test('signs the request it hands to the runtime client', async () => {
        const calls = stubFetch()
        const client = new AzureSharedKeyRuntimeClient('blob', new AzureRestRuntimeClient(ENDPOINT, ACCOUNT),
            () => AZURE_DEVELOPMENT_ACCOUNT_KEY, () => DATE)

        await client.fetch(`/${ACCOUNT}/c/b`, {method: 'PUT', headers: {'x-ms-blob-type': 'BlockBlob'}, body: new Uint8Array([7])})

        expect(calls).toHaveLength(1)
        const sent = calls[0].headers
        expect(calls[0].url).toBe(`${ENDPOINT}/${ACCOUNT}/c/b`)
        expect(sent.get('x-ms-date')).toBe(HTTP_DATE)
        expect(sent.get('x-ms-version')).toBe('2021-12-02')
        const expected = stringToSign({
            service: 'blob',
            method: 'PUT',
            url: new URL(`${ENDPOINT}/${ACCOUNT}/c/b`),
            headers: sent,
            body: new Uint8Array([7]),
            accountName: ACCOUNT,
            accountKey: AZURE_DEVELOPMENT_ACCOUNT_KEY,
            date: DATE,
        })
        expect(sent.get('authorization')).toBe(`SharedKey ${ACCOUNT}:${hmac(AZURE_DEVELOPMENT_ACCOUNT_KEY, expected)}`)
    })

    test('sends x-ms-version even where the caller asked the runtime client to leave it out', async () => {
        const calls = stubFetch()
        const client = new AzureSharedKeyRuntimeClient('queue', new AzureRestRuntimeClient(ENDPOINT, ACCOUNT))

        await client.fetch(`/${ACCOUNT}-queue?comp=list`, {method: 'GET'}, {includeStorageApiVersion: false})

        expect(calls[0].headers.get('x-ms-version')).toBe('2021-12-02')
    })

    test('reads the key per request', async () => {
        const calls = stubFetch()
        const client = new AzureSharedKeyRuntimeClient('blob', new AzureRestRuntimeClient(ENDPOINT, ACCOUNT),
            azureAccountKey, () => DATE)

        await client.fetch(`/${ACCOUNT}?comp=list`, {method: 'GET'})
        process.env.FLOCI_AZURE_ACCOUNT_KEY = Buffer.from('rotated').toString('base64')
        await client.fetch(`/${ACCOUNT}?comp=list`, {method: 'GET'})

        expect(calls[1].headers.get('authorization')).not.toBe(calls[0].headers.get('authorization'))
    })

    test('exposes the runtime client endpoint and account', () => {
        const client = new AzureSharedKeyRuntimeClient('table', new AzureRestRuntimeClient(ENDPOINT, 'acct'))

        expect(client.endpoint).toBe(ENDPOINT)
        expect(client.accountName).toBe('acct')
    })
})

describe('azureAccountKey', () => {
    test('defaults to the development key', () => {
        delete process.env.FLOCI_AZURE_ACCOUNT_KEY

        expect(azureAccountKey()).toBe(AZURE_DEVELOPMENT_ACCOUNT_KEY)
    })

    test('FLOCI_AZURE_ACCOUNT_KEY wins', () => {
        process.env.FLOCI_AZURE_ACCOUNT_KEY = ' a2V5 '

        expect(azureAccountKey()).toBe('a2V5')
    })

    test('a blank FLOCI_AZURE_ACCOUNT_KEY falls back to the development key', () => {
        process.env.FLOCI_AZURE_ACCOUNT_KEY = '  '

        expect(azureAccountKey()).toBe(AZURE_DEVELOPMENT_ACCOUNT_KEY)
    })
})

describe('storage adapters', () => {
    test('Blob, Queue and Table sign with Shared Key by default', async () => {
        const calls = stubFetch()

        await new AzureStorageAdapter().list().catch(() => undefined)
        await new AzureQueueAdapter().list().catch(() => undefined)
        await new AzureTableAdapter().list().catch(() => undefined)

        expect(calls).toHaveLength(3)
        for (const call of calls) {
            expect(call.headers.get('authorization')).toStartWith(`SharedKey ${ACCOUNT}:`)
        }
    })
})

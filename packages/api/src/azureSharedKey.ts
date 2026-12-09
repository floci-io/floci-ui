import {createHmac} from 'node:crypto'
import {
    AZURE_STORAGE_API_VERSION,
    azure,
    azureAccountKey,
    type AzureRuntimeClient,
    type AzureRuntimeFetchOptions,
} from './azure'
import {ValidationError} from './cloud-spi/errors'

/** The storage services whose requests an account key signs. Table signs a shorter string than Blob and Queue. */
export type AzureStorageService = 'blob' | 'queue' | 'table'

/** What fetch sends as Content-Type for a string body that names none, so the signature can include it. */
const STRING_BODY_CONTENT_TYPE = 'text/plain;charset=UTF-8'

/**
 * Signs every request with Shared Key (Authorize with Shared Key) before handing it to the shared runtime client,
 * so the Blob, Queue and Table views keep working when floci-az refuses anonymous storage requests
 * (parity-overrides.strict-storage-access) or checks the signing key (strict-storage-keys). The key stays on the
 * API server: it is read from the environment per request and never leaves this process.
 */
export class AzureSharedKeyRuntimeClient implements AzureRuntimeClient {
    constructor(
        private readonly service: AzureStorageService,
        private readonly inner: AzureRuntimeClient = azure,
        private readonly accountKey: () => string = azureAccountKey,
        private readonly now: () => Date = () => new Date(),
    ) {}

    get endpoint(): string {
        return this.inner.endpoint
    }

    get accountName(): string {
        return this.inner.accountName
    }

    fetch(path: string, init: RequestInit, options: AzureRuntimeFetchOptions = {}): Promise<Response | null> {
        const url = new URL(`${this.endpoint}${path}`)
        const headers = signedHeaders({
            service: this.service,
            method: init.method ?? 'GET',
            url,
            headers: new Headers(init.headers),
            body: init.body,
            accountName: this.accountName,
            accountKey: this.accountKey(),
            date: this.now(),
        })
        return this.inner.fetch(path, {...init, headers}, {...options, includeStorageApiVersion: true})
    }
}

export const azureBlobStorage = new AzureSharedKeyRuntimeClient('blob')
export const azureQueueStorage = new AzureSharedKeyRuntimeClient('queue')
export const azureTableStorage = new AzureSharedKeyRuntimeClient('table')

export interface SharedKeyRequest {
    service: AzureStorageService
    method: string
    url: URL
    headers: Headers
    body: BodyInit | null | undefined
    accountName: string
    accountKey: string
    date: Date
}

/** The request's headers as a plain record, with x-ms-date, x-ms-version and the SharedKey Authorization added. */
export function signedHeaders(request: SharedKeyRequest): Record<string, string> {
    const headers = new Headers(request.headers)
    headers.set('x-ms-date', request.date.toUTCString())
    if (!headers.has('x-ms-version')) {
        headers.set('x-ms-version', AZURE_STORAGE_API_VERSION)
    }
    if (typeof request.body === 'string' && !headers.has('content-type')) {
        headers.set('content-type', STRING_BODY_CONTENT_TYPE)
    }
    if (request.body instanceof Blob && request.body.type && !headers.has('content-type')) {
        headers.set('content-type', request.body.type)
    }
    const signature = createHmac('sha256', Buffer.from(request.accountKey, 'base64'))
        .update(stringToSign({...request, headers}), 'utf8')
        .digest('base64')
    headers.set('authorization', `SharedKey ${request.accountName}:${signature}`)
    return Object.fromEntries(headers.entries())
}

/** The string Azure Storage signs for a Shared Key request, as floci-az and Azure rebuild it. */
export function stringToSign(request: SharedKeyRequest): string {
    const verb = request.method.toUpperCase()
    const resource = `/${request.accountName}${request.url.pathname}`
    if (request.service === 'table') {
        return [
            verb,
            header(request.headers, 'content-md5'),
            header(request.headers, 'content-type'),
            header(request.headers, 'x-ms-date'),
            resource + compSuffix(request.url),
        ].join('\n')
    }
    return [
        verb,
        header(request.headers, 'content-encoding'),
        header(request.headers, 'content-language'),
        contentLength(request.body),
        header(request.headers, 'content-md5'),
        header(request.headers, 'content-type'),
        // Empty because x-ms-date is set.
        '',
        header(request.headers, 'if-modified-since'),
        header(request.headers, 'if-match'),
        header(request.headers, 'if-none-match'),
        header(request.headers, 'if-unmodified-since'),
        header(request.headers, 'range'),
        canonicalizedHeaders(request.headers) + resource + canonicalizedQuery(request.url),
    ].join('\n')
}

function header(headers: Headers, name: string): string {
    return headers.get(name) ?? ''
}

function compSuffix(url: URL): string {
    const comp = url.searchParams.get('comp')
    if (comp === null) return ''
    return `?comp=${comp}`
}

/** Every x-ms- header, lowercased, sorted by name and trimmed, one `name:value` line each. */
function canonicalizedHeaders(headers: Headers): string {
    return [...headers.entries()]
        .filter(([name]) => name.startsWith('x-ms-'))
        .sort(([a], [b]) => compareCodePoints(a, b))
        .map(([name, value]) => `${name}:${value.trim()}\n`)
        .join('')
}

/** Each query parameter on its own line: lowercased name, then its decoded values sorted and comma-joined. */
function canonicalizedQuery(url: URL): string {
    const parameters = new Map<string, string[]>()
    for (const [name, value] of url.searchParams) {
        const key = name.toLowerCase()
        parameters.set(key, [...(parameters.get(key) ?? []), value])
    }
    return [...parameters.keys()]
        .sort(compareCodePoints)
        .map((name) => `\n${name}:${[...(parameters.get(name) ?? [])].sort(compareCodePoints).join(',')}`)
        .join('')
}

function compareCodePoints(a: string, b: string): number {
    if (a < b) return -1
    if (a > b) return 1
    return 0
}

/** The byte length fetch will send, or empty for none: services from 2015-02-21 sign a zero length as empty. */
function contentLength(body: BodyInit | null | undefined): string {
    const length = byteLength(body)
    if (length === 0) return ''
    return String(length)
}

function byteLength(body: BodyInit | null | undefined): number {
    if (body === undefined || body === null) return 0
    if (typeof body === 'string') return Buffer.byteLength(body, 'utf8')
    if (body instanceof ArrayBuffer) return body.byteLength
    if (ArrayBuffer.isView(body)) return body.byteLength
    if (body instanceof Blob) return body.size
    throw new ValidationError('An Azure storage request body must be a string, bytes or a Blob to be signed')
}

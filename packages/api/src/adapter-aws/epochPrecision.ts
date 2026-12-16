/**
 * AWS sends epoch timestamps with millisecond precision. A runtime that sends more
 * fraction digits than a double holds makes the SDK refuse the whole response
 * ("Epoch timestamps must be expressed as floating point numbers"), so nothing in
 * it can be read. This cuts such a timestamp back to milliseconds before the SDK
 * parses the body. Only keys that name a time are touched, and only as JSON numbers.
 */
const TIME_NUMBER = /("[A-Za-z]*(?:Time|Date|On)"\s*:\s*)(-?\d+\.\d+(?:[eE][+-]?\d+)?)(?![\d.eE+-])/g
const OVERPRECISE_FRACTION = /^(-?\d+\.\d{3})\d+$/

export function truncateEpochPrecision(json: string): string {
    return json.replace(TIME_NUMBER, (match, key: string, number: string) => {
        const fixedPoint = OVERPRECISE_FRACTION.exec(number)
        if (fixedPoint) return key + fixedPoint[1]
        if (!/[eE]/.test(number)) return match
        // An exponent moves the decimal point, so the value is cut, not its digits.
        const seconds = Number(number)
        return Number.isFinite(seconds) ? key + String(Math.trunc(seconds * 1000) / 1000) : match
    })
}

interface MiddlewareHost {
    middlewareStack: {add: (middleware: never, options: never) => void}
}

interface HttpResponseLike {
    headers?: Record<string, string>
    body?: unknown
}

/** Makes a JSON-protocol client read responses whose timestamps carry more than millisecond precision. */
export function readingOverpreciseEpochs<T extends MiddlewareHost>(client: T): T {
    const middleware = (next: (args: unknown) => Promise<{response?: HttpResponseLike}>) => async (args: unknown) => {
        const result = await next(args)
        const response = result.response
        if (response?.body !== undefined && isJson(response.headers)) {
            try {
                const text = new TextDecoder().decode(await collect(response.body))
                response.body = new TextEncoder().encode(truncateEpochPrecision(text))
            } catch (error) {
                // The SDK reports a body it could not read together with the response it
                // came in. Hand it a body that fails the same way, so it still does.
                response.body = new ReadableStream({start: (controller) => controller.error(error)})
            }
        }
        return result
    }
    // Low priority in the deserialize step runs closest to the transport, so the SDK's parser sees the result.
    client.middlewareStack.add(middleware as never, {step: 'deserialize', priority: 'low', name: 'truncateEpochPrecision'} as never)
    return client
}

function isJson(headers: Record<string, string> = {}): boolean {
    const type = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
    return type.includes('json')
}

async function collect(body: unknown): Promise<Uint8Array> {
    if (body instanceof Uint8Array) return body
    if (typeof body === 'string') return new TextEncoder().encode(body)
    const chunks: Uint8Array[] = []
    for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
        chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    }
    const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
    }
    return bytes
}

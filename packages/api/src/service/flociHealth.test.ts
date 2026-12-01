import {afterEach, describe, expect, test} from 'bun:test'
import {RuntimeUnavailableError} from '../cloud-spi/errors'
import {LEGACY_HEALTH, cloudHealthProbe, probeFlociHealth, readFlociHealth, wantsLegacyHealth} from './flociHealth'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4577'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function stubFetch(handler: (url: string) => Response) {
    const calls: string[] = []
    globalThis.fetch = (async (url: string | URL | Request) => {
        calls.push(String(url))
        return handler(String(url))
    }) as unknown as typeof fetch
    return calls
}

function probe(rejectClientErrors: boolean) {
    return probeFlociHealth({endpoint: ENDPOINT, path: '/_floci/health', label: 'Floci-AZ', rejectClientErrors})
}

describe('wantsLegacyHealth', () => {
    test('is a 404 or a 503 without a health report, nothing else', () => {
        expect(wantsLegacyHealth(404, null)).toBe(true)
        expect(wantsLegacyHealth(503, null)).toBe(true)
        expect(wantsLegacyHealth(503, 'DOWN')).toBe(false)
        expect(wantsLegacyHealth(200, null)).toBe(false)
        expect(wantsLegacyHealth(401, null)).toBe(false)
    })
})

describe('readFlociHealth', () => {
    const read = () => readFlociHealth<{status?: string; version?: string}>((path) => globalThis.fetch(`${ENDPOINT}${path}`), LEGACY_HEALTH.gcp)

    test('returns the contract report without a legacy request', async () => {
        const calls = stubFetch(() => new Response('{"status":"UP","version":"1.0.0"}', {status: 200}))
        expect(await read()).toEqual({status: 'UP', version: '1.0.0'})
        expect(calls).toEqual([`${ENDPOINT}/_floci/health`])
    })

    test('returns the legacy report after a 404 or a foreign 503', async () => {
        for (const contract of [new Response('', {status: 404}), new Response('{"error":{"code":503}}', {status: 503})]) {
            const calls = stubFetch((url) => url.endsWith('/_floci/health')
                ? contract
                : new Response('{"version":"0.9.0"}', {status: 200}))
            expect(await read()).toEqual({version: '0.9.0'})
            expect(calls).toEqual([`${ENDPOINT}/_floci/health`, `${ENDPOINT}/_floci-gcp/health`])
        }
    })

    test('returns null when no path answers with a report', async () => {
        stubFetch(() => new Response('Service Unavailable', {status: 503}))
        expect(await read()).toBeNull()
    })
})

describe('probeFlociHealth', () => {
    test('probes the health path on the endpoint', async () => {
        const calls = stubFetch(() => new Response('{"status":"UP"}', {status: 200}))
        await probe(true)
        expect(calls).toEqual([`${ENDPOINT}/_floci/health`])
    })

    test('counts a 503 that carries a health report as reachable', async () => {
        // Floci-AZ answers 503 with a body when one of its services reports a problem.
        stubFetch(() => new Response('{"status":"DOWN","services":{"sql":"problem"}}', {status: 503}))
        await expect(probe(true)).resolves.toEqual({hint: null})
    })

    test('reports a 503 without a health report, and other 5xx, as unavailable', async () => {
        for (const response of [
            () => new Response('', {status: 503}),
            () => new Response('Service Unavailable', {status: 503}),
            () => new Response('{"message":"no"}', {status: 503}),
            () => new Response('{"status":"DOWN"}', {status: 500}),
        ]) {
            stubFetch(response)
            await expect(probe(false)).rejects.toBeInstanceOf(RuntimeUnavailableError)
        }
    })

    test('reports a 4xx as unavailable only when asked', async () => {
        stubFetch(() => new Response('', {status: 404}))
        await expect(probe(true)).rejects.toThrow(`Floci-AZ at ${ENDPOINT} returned HTTP 404`)
        await expect(probe(false)).resolves.toEqual({hint: null})
    })

    test('reports a refused connection as unavailable, naming the endpoint', async () => {
        globalThis.fetch = (async () => {
            throw new Error('connection refused')
        }) as unknown as typeof fetch
        await expect(probe(false)).rejects.toThrow(`Cannot reach Floci-AZ at ${ENDPOINT}: connection refused`)
    })
})

describe('probeFlociHealth with a legacy fallback', () => {
    const GCP = 'http://localhost:4588'
    const OCI = 'http://localhost:4599'
    const gcpProbe = () => probeFlociHealth(cloudHealthProbe('gcp', GCP))
    const ociProbe = () => probeFlociHealth(cloudHealthProbe('oci', OCI))
    /** A runtime that answers `contract` on /_floci/health and `legacy` on any other path. */
    const runtime = (contract: () => Response, legacy: () => Response) =>
        (url: string) => url.endsWith('/_floci/health') ? contract() : legacy()

    test('gcp and oci probe /_floci/health first, and a 200 gets no legacy request', async () => {
        for (const [probeOf, endpoint] of [[gcpProbe, GCP], [ociProbe, OCI]] as const) {
            const calls = stubFetch(() => new Response('{"status":"UP"}', {status: 200}))
            await expect(probeOf()).resolves.toEqual({hint: null})
            expect(calls).toEqual([`${endpoint}/_floci/health`])
        }
    })

    test('a 404 then a legacy 200 is connected, with the upgrade hint', async () => {
        const calls = stubFetch(runtime(
            // An older floci-gcp answers /_floci/health with a Cloud Storage error; the body is never read.
            () => new Response('{"error":{"code":404,"message":"bucket not found"}}', {status: 404}),
            () => new Response('{"services":{"gcs":"running"}}', {status: 200}),
        ))
        const {hint} = await gcpProbe()
        expect(calls).toEqual([`${GCP}/_floci/health`, `${GCP}/_floci-gcp/health`])
        expect(hint).toContain('older than floci-gcp 0.14.0')

        const ociCalls = stubFetch(runtime(() => new Response('', {status: 404}), () => new Response('{}', {status: 200})))
        expect((await ociProbe()).hint).toContain('older than floci-oci 0.7.0')
        expect(ociCalls).toEqual([`${OCI}/_floci/health`, `${OCI}/_floci-oci/health`])
    })

    test('a 503 without a health report then a legacy 200 is connected, with the upgrade hint', async () => {
        // An older floci-gcp with Cloud Storage disabled answers /_floci/health with a Google 503.
        const calls = stubFetch(runtime(
            () => new Response('{"error":{"code":503,"message":"GCS is disabled","status":"UNAVAILABLE"}}', {status: 503}),
            () => new Response('{"services":{}}', {status: 200}),
        ))
        expect((await gcpProbe()).hint).toContain('older than floci-gcp 0.14.0')
        expect(calls).toEqual([`${GCP}/_floci/health`, `${GCP}/_floci-gcp/health`])
    })

    test('a 503 with a health status is an answered DOWN and gets no legacy request', async () => {
        const calls = stubFetch(() => new Response('{"status":"DOWN","services":{"gcs":"problem"}}', {status: 503}))
        await expect(gcpProbe()).resolves.toEqual({hint: null})
        expect(calls).toEqual([`${GCP}/_floci/health`])
    })

    test('a 401 gets no legacy request and counts as unavailable', async () => {
        const calls = stubFetch(() => new Response('', {status: 401}))
        await expect(ociProbe()).rejects.toThrow(`Floci-OCI at ${OCI} returned HTTP 401`)
        expect(calls).toEqual([`${OCI}/_floci/health`])
    })

    test('a 404 on both paths is not a Floci runtime', async () => {
        const calls = stubFetch(() => new Response('', {status: 404}))
        await expect(gcpProbe()).rejects.toThrow(`Floci-GCP at ${GCP} returned HTTP 404`)
        expect(calls).toHaveLength(2)
    })

    test('a foreign 503 with no legacy path stays unavailable', async () => {
        stubFetch(runtime(() => new Response('Service Unavailable', {status: 503}), () => new Response('', {status: 404})))
        await expect(gcpProbe()).rejects.toThrow(`Floci-GCP at ${GCP} returned HTTP 503`)
    })

    test('a legacy answer that is itself unavailable decides', async () => {
        stubFetch(runtime(() => new Response('', {status: 404}), () => new Response('', {status: 500})))
        await expect(gcpProbe()).rejects.toThrow(`Floci-GCP at ${GCP} returned HTTP 500`)
    })

    test('aws and azure have no fallback', async () => {
        const calls = stubFetch(() => new Response('', {status: 404}))
        await expect(probeFlociHealth(cloudHealthProbe('azure', ENDPOINT))).rejects.toBeInstanceOf(RuntimeUnavailableError)
        await expect(probeFlociHealth(cloudHealthProbe('aws', 'http://localhost:4566'))).resolves.toEqual({hint: null})
        expect(calls).toEqual([`${ENDPOINT}/_floci/health`, 'http://localhost:4566/_floci/health'])
    })
})

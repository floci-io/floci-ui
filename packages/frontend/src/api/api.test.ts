import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {apiEndpointKeys, createApiClient} from './api'
import {copyStorageObject, deleteStorageObject, emptyStorageBucket, exportPaymentCryptographyKey, listStorageObjects, uploadStorageObject} from './cloudProxyClient'
import {ACCOUNT_HEADER, setAccountId} from '@/lib/accountStore'
import {REGION_HEADER, setRegion} from '@/lib/regionStore'
import {scopeHeaders} from '@/lib/requestScope'

const ACTIVE = '111111111111'
const CONFIRMED = '222222222222'

let fetchMock: ReturnType<typeof vi.fn>

/** Headers of the nth fetch, as they would go on the wire. */
function sentHeaders(call = 0): Headers {
    const init = fetchMock.mock.calls[call][1] as RequestInit
    return new Headers(init.headers)
}

describe('shared request interceptors', () => {
    beforeEach(() => {
        setAccountId(ACTIVE)
        fetchMock = vi.fn(async () => new Response(JSON.stringify({deleted: 3}), {
            status: 200,
            headers: {'content-type': 'application/json'},
        }))
        vi.stubGlobal('fetch', fetchMock)
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    const families: Array<[string, string, Record<string, string> | undefined]> = [
        ['cloud proxy', apiEndpointKeys.clouds.list, undefined],
        ['legacy EC2', apiEndpointKeys.aws.ec2.instances.list, undefined],
        ['legacy EKS', apiEndpointKeys.aws.eks.clusters.list, undefined],
        ['legacy Secrets Manager', apiEndpointKeys.aws.secretsmanager.secrets.list, undefined],
    ]

    for (const [family, key, pathParams] of families) {
        test(`${family} requests fall back to the active account, keep Accept and send one bearer token`, async () => {
            const client = createApiClient(() => 'token-1')

            await client.call(key, {}, pathParams)

            const headers = sentHeaders()
            expect(headers.get(ACCOUNT_HEADER)).toBe(ACTIVE)
            expect(headers.get('accept')).toBe('application/json')
            expect(headers.get('authorization')).toBe('Bearer token-1')
        })
    }

    test('sends no region header until a region is selected, then the selected one', async () => {
        const client = createApiClient()
        setRegion(null)

        await client.call(apiEndpointKeys.clouds.list)
        setRegion('eu-central-1')
        await client.call(apiEndpointKeys.clouds.list)
        setRegion(null)

        expect(sentHeaders(0).get(REGION_HEADER)).toBeNull()
        expect(sentHeaders(1).get(REGION_HEADER)).toBe('eu-central-1')
    })

    test('an explicit region header is kept, and a malformed one is refused before fetch', async () => {
        const client = createApiClient()
        setRegion('eu-central-1')

        await client.call(apiEndpointKeys.clouds.list, {headers: {[REGION_HEADER]: 'us-west-2'}})
        await expect(client.call(apiEndpointKeys.clouds.list, {headers: {[REGION_HEADER]: 'nope'}}))
            .rejects.toThrow('Invalid region override')
        setRegion(null)

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(sentHeaders().get(REGION_HEADER)).toBe('us-west-2')
    })

    test('a request pinned to the console default sends no region, whatever is selected', async () => {
        const client = createApiClient()
        setRegion('eu-central-1')

        await client.call(apiEndpointKeys.clouds.list, {headers: scopeHeaders({accountId: CONFIRMED, region: null})})
        await client.call(apiEndpointKeys.clouds.list, {headers: scopeHeaders({accountId: CONFIRMED, region: 'us-west-2'})})
        setRegion(null)

        expect(sentHeaders(0).get(REGION_HEADER)).toBeNull()
        expect(sentHeaders(0).get(ACCOUNT_HEADER)).toBe(CONFIRMED)
        expect(sentHeaders(1).get(REGION_HEADER)).toBe('us-west-2')
    })

    test('a JSON body keeps its Content-Type through both interceptors', async () => {
        const client = createApiClient(() => 'token-1')

        await client.call(apiEndpointKeys.clouds.resources.create, {body: {bucketName: 'logs'}}, {cloud: 'aws', service: 'storage'})

        expect(sentHeaders().get('content-type')).toBe('application/json')
        expect(sentHeaders().get('authorization')).toBe('Bearer token-1')
    })

    test('an explicit account header is kept, whatever its case, and sent once', async () => {
        const client = createApiClient()

        await client.call(apiEndpointKeys.clouds.list, {headers: {'X-Floci-Account-Id': CONFIRMED}})

        expect(sentHeaders().get(ACCOUNT_HEADER)).toBe(CONFIRMED)
    })

    for (const value of ['12345', 'abcdefghijkl', '1111111111111', '']) {
        test(`a malformed explicit account header ${JSON.stringify(value)} is refused before fetch`, async () => {
            const client = createApiClient()

            await expect(client.call(apiEndpointKeys.clouds.list, {headers: {[ACCOUNT_HEADER]: value}}))
                .rejects.toThrow('Invalid account ID override')
            expect(fetchMock).not.toHaveBeenCalled()
        })
    }

    test('object calls send the account and region they were given, not the active ones', async () => {
        setRegion('eu-central-1')
        const scope = {accountId: CONFIRMED, region: 'us-west-2'}
        await listStorageObjects(scope, 'aws', 'logs')
        await uploadStorageObject(scope, 'aws', 'logs', 'a.txt', new Blob(['x'], {type: 'text/plain'}))
        await deleteStorageObject(scope, 'aws', 'logs', 'a.txt')
        await copyStorageObject(scope, 'aws', 'logs', 'a.txt', 'b.txt')
        setRegion(null)

        expect(fetchMock).toHaveBeenCalledTimes(4)
        for (let call = 0; call < 4; call += 1) {
            expect(sentHeaders(call).get(ACCOUNT_HEADER)).toBe(CONFIRMED)
            expect(sentHeaders(call).get(REGION_HEADER)).toBe('us-west-2')
        }
        expect(sentHeaders(1).get('content-type')).toBe('text/plain')
    })

    test('object calls pinned to the console default send no region, whatever is selected', async () => {
        setRegion('eu-central-1')
        const scope = {accountId: CONFIRMED, region: null}
        await listStorageObjects(scope, 'aws', 'logs')
        await uploadStorageObject(scope, 'aws', 'logs', 'a.txt', new Blob(['x'], {type: 'text/plain'}))
        await deleteStorageObject(scope, 'aws', 'logs', 'a.txt')
        await copyStorageObject(scope, 'aws', 'logs', 'a.txt', 'b.txt')
        await emptyStorageBucket(scope, 'aws', 'logs')
        setRegion(null)

        expect(fetchMock).toHaveBeenCalledTimes(5)
        for (let call = 0; call < 5; call += 1) {
            expect(sentHeaders(call).get(ACCOUNT_HEADER)).toBe(CONFIRMED)
            expect(sentHeaders(call).get(REGION_HEADER)).toBeNull()
        }
    })

    test('emptyStorageBucket runs against the confirmed account and region, not the active ones', async () => {
        setRegion('eu-central-1')
        const result = await emptyStorageBucket({accountId: CONFIRMED, region: 'us-west-2'}, 'aws', 'logs')
        setRegion(null)

        expect(result).toEqual({deleted: 3})
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
        expect(url).toBe('/api/clouds/aws/services/storage/resources/logs/empty')
        expect(init.method).toBe('POST')
        expect(sentHeaders().get(ACCOUNT_HEADER)).toBe(CONFIRMED)
        expect(sentHeaders().get(REGION_HEADER)).toBe('us-west-2')
    })

    test('the export of a payment key is a registered endpoint', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({keyMaterial: 'D0112K1AB00E0000'}), {
                status: 200,
                headers: {'content-type': 'application/json'},
            }),
        );
        // An endpoint key that is not in the registry is refused by the client
        // before a request is made, so the export would never reach the API.
        await exportPaymentCryptographyKey('aws', 'paymentcryptography', 'key/abc', {
            wrappingKeyArn: 'key/def',
        })

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
        expect(url).toBe('/api/clouds/aws/services/paymentcryptography/resources/key%2Fabc/export')
        expect(init.method).toBe('POST')
    })

    test('an export that produced no material is refused', async () => {
        // The answer is checked here, so an export that produced nothing is a
        // message the panel knows how to show rather than a silent success.
        await expect(
            exportPaymentCryptographyKey('aws', 'paymentcryptography', 'key/abc', {
                wrappingKeyArn: 'key/def',
            }),
        ).rejects.toThrow(/no key material/i)
    })
})

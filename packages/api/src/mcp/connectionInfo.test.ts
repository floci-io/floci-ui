import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {connectionInfo} from './connectionInfo'

const VARIABLES = [
    'FLOCI_CLOUD', 'FLOCI_CLIENT_HOST', 'FLOCI_ENDPOINT', 'AWS_ENDPOINT_URL', 'AWS_ACCESS_KEY_ID', 'AWS_REGION',
    'FLOCI_AZURE_ENDPOINT', 'FLOCI_AZ_ENDPOINT', 'FLOCI_AZURE_ACCOUNT_NAME', 'FLOCI_AZURE_SUBSCRIPTION_ID',
    'FLOCI_GCP_ENDPOINT', 'FLOCI_GP_ENDPOINT', 'FLOCI_GCP_PROJECT',
    'FLOCI_OCI_ENDPOINT', 'FLOCI_OCI_REGION', 'FLOCI_OCI_NAMESPACE',
]

let saved: Record<string, string | undefined>

beforeEach(() => {
    saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]))
    for (const name of VARIABLES) delete process.env[name]
})

afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
})

describe('connectionInfo', () => {
    test('aws: the endpoint, account and region the console uses, as SDK variables', () => {
        process.env.FLOCI_ENDPOINT = 'http://localhost:14566'
        process.env.AWS_REGION = 'eu-west-1'
        const info = connectionInfo('aws')
        expect(info.endpoint).toBe('http://localhost:14566')
        expect(info.identity).toEqual({accountId: '000000000000', region: 'eu-west-1'})
        expect(info.env.AWS_ENDPOINT_URL).toBe('http://localhost:14566')
        expect(info.env.AWS_REGION).toBe('eu-west-1')
        expect(info.env.AWS_DEFAULT_REGION).toBe('eu-west-1')
        expect(info.env.AWS_ACCESS_KEY_ID).toBe('000000000000')
        expect(info.env.AWS_SECRET_ACCESS_KEY).toBeTruthy()
    })

    test('aws: a named account and region select their own credentials', () => {
        const info = connectionInfo('aws', {account: '111122223333', region: 'ap-south-1'})
        expect(info.identity).toEqual({accountId: '111122223333', region: 'ap-south-1'})
        expect(info.env.AWS_ACCESS_KEY_ID).toBe('111122223333')
        expect(info.env.AWS_REGION).toBe('ap-south-1')
    })

    test('aws: a real access key on the server is never returned', () => {
        process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'
        const info = connectionInfo('aws')
        expect(info.env.AWS_ACCESS_KEY_ID).toBe('000000000000')
        expect(info.env.AWS_SECRET_ACCESS_KEY).toBe('test')
        expect(JSON.stringify(info)).not.toContain('AKIAIOSFODNN7EXAMPLE')
        expect(info.notes.join(' ')).toContain('not returned')
    })

    test('aws: the emulator key test is returned as it is', () => {
        process.env.AWS_ACCESS_KEY_ID = 'test'
        expect(connectionInfo('aws').env.AWS_ACCESS_KEY_ID).toBe('test')
    })

    test('azure: a storage connection string for the configured account on the configured endpoint', () => {
        process.env.FLOCI_AZURE_ENDPOINT = 'http://localhost:14577'
        process.env.FLOCI_AZURE_ACCOUNT_NAME = 'teststore'
        const info = connectionInfo('azure')
        expect(info.identity.storageAccount).toBe('teststore')
        const connection = info.env.AZURE_STORAGE_CONNECTION_STRING
        expect(connection).toContain('AccountName=teststore;')
        expect(connection).toContain('BlobEndpoint=http://localhost:14577/teststore;')
        expect(connection).toContain('QueueEndpoint=http://localhost:14577/teststore-queue;')
        expect(connection).toContain('TableEndpoint=http://localhost:14577/teststore-table;')
        // The well-known devstoreaccount1 key: floci-az refuses any other when it checks keys.
        expect(connection).toContain(
            'AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;',
        )
        expect(info.notes.join(' ')).toContain('floci az setup')
    })

    test('gcp: emulator hosts for the SDKs and endpoint overrides for gcloud', () => {
        process.env.FLOCI_GCP_ENDPOINT = 'http://localhost:14588'
        process.env.FLOCI_GCP_PROJECT = 'my-project'
        const info = connectionInfo('gcp')
        expect(info.identity.project).toBe('my-project')
        expect(info.env.STORAGE_EMULATOR_HOST).toBe('http://localhost:14588')
        expect(info.env.PUBSUB_EMULATOR_HOST).toBe('localhost:14588')
        expect(info.env.CLOUDSDK_CORE_PROJECT).toBe('my-project')
        expect(info.env.CLOUDSDK_API_ENDPOINT_OVERRIDES_STORAGE).toBe('http://localhost:14588/storage/v1/')
        expect(info.env.CLOUDSDK_API_ENDPOINT_OVERRIDES_CONTAINER).toBe('http://localhost:14588/container/')
        expect(info.env.CLOUDSDK_API_ENDPOINT_OVERRIDES_SECRETMANAGER).toBe('http://localhost:14588/')
    })

    test('gcp: an https endpoint keeps its scheme for the storage emulator', () => {
        process.env.FLOCI_GCP_ENDPOINT = 'https://emulator.example:8443'
        const info = connectionInfo('gcp')
        expect(info.env.STORAGE_EMULATOR_HOST).toBe('https://emulator.example:8443')
        expect(info.env.PUBSUB_EMULATOR_HOST).toBe('emulator.example:8443')
    })

    test('oci: one endpoint for the CLI and SDKs, with the tenancy and region', () => {
        process.env.FLOCI_OCI_ENDPOINT = 'http://localhost:14599'
        process.env.FLOCI_OCI_REGION = 'eu-frankfurt-1'
        const info = connectionInfo('oci')
        expect(info.env).toEqual({OCI_CLI_ENDPOINT: 'http://localhost:14599', FLOCI_OCI_ENDPOINT: 'http://localhost:14599'})
        expect(info.identity.region).toBe('eu-frankfurt-1')
        expect(info.identity.tenancyId).toStartWith('ocid1.tenancy.')
        expect(info.identity.namespace).toBeUndefined()
        expect(info.notes.join(' ')).toContain('GET http://localhost:14599/n/')
    })

    test('oci: a configured namespace is returned, with no note on finding it', () => {
        process.env.FLOCI_OCI_NAMESPACE = 'my-namespace'
        const info = connectionInfo('oci')
        expect(info.identity.namespace).toBe('my-namespace')
        expect(info.notes.join(' ')).not.toContain('/n/')
    })

    test('FLOCI_ENDPOINT names the scoped cloud\'s endpoint', () => {
        process.env.FLOCI_CLOUD = 'oci'
        process.env.FLOCI_ENDPOINT = 'http://localhost:24599'
        expect(connectionInfo('oci').endpoint).toBe('http://localhost:24599')
        expect(connectionInfo('aws').endpoint).toBe('http://localhost:4566')
    })

    test('a container\'s host.docker.internal is localhost for clients on the user\'s machine', () => {
        process.env.FLOCI_ENDPOINT = 'http://host.docker.internal:4566'
        const info = connectionInfo('aws')
        expect(info.endpoint).toBe('http://localhost:4566')
        expect(info.serverEndpoint).toBe('http://host.docker.internal:4566')
        expect(info.env.AWS_ENDPOINT_URL).toBe('http://localhost:4566')
        expect(info.notes.at(-1)).toContain('host.docker.internal')
    })

    test('an endpoint on another host is reported as it is, with a note on container names', () => {
        process.env.AWS_ENDPOINT_URL = 'http://floci:4566'
        const info = connectionInfo('aws')
        expect(info.endpoint).toBe('http://floci:4566')
        expect(info.serverEndpoint).toBeUndefined()
        expect(info.notes.at(-1)).toContain('FLOCI_CLIENT_HOST')
    })

    test('FLOCI_CLIENT_HOST names the host clients use, such as localhost for a Compose service', () => {
        process.env.FLOCI_CLIENT_HOST = 'localhost'
        process.env.FLOCI_AZURE_ENDPOINT = 'http://floci-az:4577'
        const info = connectionInfo('azure')
        expect(info.endpoint).toBe('http://localhost:4577')
        expect(info.serverEndpoint).toBe('http://floci-az:4577')
        expect(info.env.AZURE_STORAGE_CONNECTION_STRING).toContain('BlobEndpoint=http://localhost:4577/')
    })

    test('a localhost endpoint carries no note on container names', () => {
        expect(connectionInfo('aws').notes.join(' ')).not.toContain('FLOCI_CLIENT_HOST')
    })
})

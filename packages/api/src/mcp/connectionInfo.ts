import type {CloudProvider} from '../cloud-spi/types'
import {credentialsForAccount, resolveAccountId, resolveRegion} from '../aws'
import {azureAccountName, azureLocation, azureResourceGroup, azureSubscriptionId} from '../azure'
import {gcpLocation, gcpProject} from '../gcp'
import {ociNamespace, ociRegion, ociTenancyId} from '../oci'
import {cloudEndpoint} from '../service/endpoints'

/** Azurite's published development key, which Floci-AZ accepts for every storage account. */
const AZURE_DEV_KEY = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMh0=='

/** The gcloud API overrides floci-gcp's gcloud compatibility tests run with, and the path each needs. */
const GCLOUD_OVERRIDES: ReadonlyArray<readonly [api: string, path: string]> = [
    ['STORAGE', '/storage/v1/'],
    ['SECRETMANAGER', '/'],
    ['CLOUDKMS', '/'],
    ['IAM', '/'],
    ['CLOUDSCHEDULER', '/'],
    ['CONTAINER', '/container/'],
    ['SERVICEUSAGE', '/'],
]

export interface ConnectionInfo {
    cloud: CloudProvider
    /** Where a client on the user's machine reaches the emulator. */
    endpoint: string
    /** Where this server reaches it, when that differs (the server runs in a container). */
    serverEndpoint?: string
    /** Account, region, project, subscription or tenancy the console uses. */
    identity: Record<string, string>
    /** Variables that point the cloud's SDKs and CLI at the emulator, ready to export. */
    env: Record<string, string>
    /** What the variables do not cover, and the steps a CLI needs first. */
    notes: string[]
}

/**
 * Inside a container the emulators are on the Docker host, so this server may reach them at
 * host.docker.internal. The agent and the code it writes run on that host, where the same
 * emulator answers on localhost.
 */
function forClients(endpoint: string): string {
    try {
        const url = new URL(endpoint)
        if (url.hostname !== 'host.docker.internal') return endpoint
        url.hostname = 'localhost'
        return url.toString().replace(/\/$/, endpoint.endsWith('/') ? '/' : '')
    } catch {
        return endpoint
    }
}

function hostPort(endpoint: string): string {
    const url = new URL(endpoint)
    return url.port ? `${url.hostname}:${url.port}` : url.host
}

function aws(endpoint: string, account?: string, region?: string): Omit<ConnectionInfo, 'cloud' | 'endpoint'> {
    const accountId = resolveAccountId(account)
    const awsRegion = resolveRegion(region)
    const {accessKeyId, secretAccessKey} = credentialsForAccount(accountId)
    return {
        identity: {accountId, region: awsRegion},
        env: {
            AWS_ENDPOINT_URL: endpoint,
            AWS_ACCESS_KEY_ID: accessKeyId,
            AWS_SECRET_ACCESS_KEY: secretAccessKey,
            AWS_REGION: awsRegion,
            AWS_DEFAULT_REGION: awsRegion,
        },
        notes: [
            'The AWS CLI v2 and current SDKs read AWS_ENDPOINT_URL. Older ones need it on the client or `aws --endpoint-url`.',
            'A 12-digit access key is used as the account id, so the access key selects the account.',
            'S3 clients may need path-style addressing (forcePathStyle) for bucket names that are not valid host names.',
        ],
    }
}

function azure(endpoint: string): Omit<ConnectionInfo, 'cloud' | 'endpoint'> {
    const account = azureAccountName()
    const base = `${endpoint.replace(/\/$/, '')}/${account}`
    return {
        identity: {
            subscriptionId: azureSubscriptionId(),
            resourceGroup: azureResourceGroup(),
            location: azureLocation(),
            storageAccount: account,
        },
        env: {
            AZURE_STORAGE_CONNECTION_STRING: [
                'DefaultEndpointsProtocol=http',
                `AccountName=${account}`,
                `AccountKey=${AZURE_DEV_KEY}`,
                `BlobEndpoint=${base}`,
                `QueueEndpoint=${base}-queue`,
                `TableEndpoint=${base}-table`,
            ].join(';') + ';',
        },
        notes: [
            'The connection string covers the Blob, Queue and Table SDKs.',
            'The az CLI also needs the emulator certificate trusted and a registered cloud: `floci az setup` does both.',
        ],
    }
}

function gcp(endpoint: string): Omit<ConnectionInfo, 'cloud' | 'endpoint'> {
    const project = gcpProject()
    const host = hostPort(endpoint)
    const root = endpoint.replace(/\/$/, '')
    return {
        identity: {project, location: gcpLocation()},
        env: {
            STORAGE_EMULATOR_HOST: `http://${host}`,
            PUBSUB_EMULATOR_HOST: host,
            FIRESTORE_EMULATOR_HOST: host,
            DATASTORE_EMULATOR_HOST: host,
            SECRET_MANAGER_EMULATOR_HOST: host,
            CLOUDSDK_CORE_PROJECT: project,
            CLOUDSDK_AUTH_ACCESS_TOKEN: 'floci-fake-token',
            CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
            CLOUDSDK_CORE_SHOULD_PROMPT_TO_ENABLE_API: 'false',
            ...Object.fromEntries(GCLOUD_OVERRIDES.map(([api, path]) => [`CLOUDSDK_API_ENDPOINT_OVERRIDES_${api}`, `${root}${path}`])),
        },
        notes: [
            'gcloud ignores the *_EMULATOR_HOST variables; the CLOUDSDK_API_ENDPOINT_OVERRIDES_* ones redirect it, one API each. Any other gcloud group reaches real Google Cloud until its override is set.',
            'Pass the project to every client explicitly. SDKs without an emulator variable take the endpoint on the client, with anonymous credentials.',
        ],
    }
}

function oci(endpoint: string): Omit<ConnectionInfo, 'cloud' | 'endpoint'> {
    const namespace = ociNamespace()
    return {
        identity: {tenancyId: ociTenancyId(), region: ociRegion(), ...(namespace ? {namespace} : {})},
        env: {
            OCI_CLI_ENDPOINT: endpoint,
            FLOCI_OCI_ENDPOINT: endpoint,
        },
        notes: [
            'The oci CLI and SDKs still sign requests: `floci oci setup` writes a throwaway key and profile for the emulator.',
            'The tenancy is also the root compartment.',
        ],
    }
}

/**
 * How code and CLIs on the user's machine reach one emulator: the endpoint, the identity the
 * console uses, and the variables `floci <cloud> env` would export for it. Everything is read
 * from the same settings the console's adapters use, so it matches what the other tools reach.
 */
export function connectionInfo(cloud: CloudProvider, scope: {account?: string; region?: string} = {}): ConnectionInfo {
    const serverEndpoint = cloudEndpoint(cloud)
    const endpoint = forClients(serverEndpoint)
    const parts = cloud === 'aws' ? aws(endpoint, scope.account, scope.region)
        : cloud === 'azure' ? azure(endpoint)
            : cloud === 'gcp' ? gcp(endpoint)
                : oci(endpoint)
    return {
        cloud,
        endpoint,
        ...(serverEndpoint !== endpoint ? {serverEndpoint} : {}),
        ...parts,
        notes: serverEndpoint !== endpoint
            ? [...parts.notes, `This server runs in a container and reaches the emulator at ${serverEndpoint}; from the user's machine it is ${endpoint}.`]
            : parts.notes,
    }
}

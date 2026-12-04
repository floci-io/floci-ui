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

/** Access keys the emulators hand out themselves: `test`, or a 12-digit account id. */
const EMULATOR_ACCESS_KEY = /^(test|\d{12})$/
/** The shape of a real AWS secret access key. */
const AWS_SECRET_SHAPE = /^[A-Za-z0-9/+]{40}$/
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The host clients on the user's machine use for an endpoint. FLOCI_CLIENT_HOST names it
 * when the server reaches the emulators by another name, such as a Docker Compose service
 * name. Without it, host.docker.internal (this server in a container, the emulators on the
 * Docker host) becomes localhost, where the same emulator answers.
 */
function forClients(endpoint: string): string {
    const clientHost = process.env.FLOCI_CLIENT_HOST?.trim()
    try {
        const url = new URL(endpoint)
        const host = clientHost || (url.hostname === 'host.docker.internal' ? 'localhost' : undefined)
        if (!host || url.hostname === host) return endpoint
        url.hostname = host
        return url.toString().replace(/\/$/, endpoint.endsWith('/') ? '/' : '')
    } catch {
        return endpoint
    }
}

function hostOf(endpoint: string): string | undefined {
    try {
        return new URL(endpoint).hostname
    } catch {
        return undefined
    }
}

function hostPort(endpoint: string): string {
    const url = new URL(endpoint)
    return url.port ? `${url.hostname}:${url.port}` : url.host
}

/**
 * The credentials to hand a client. The console signs the default account with the server's
 * own AWS_ACCESS_KEY_ID, which may be a real key exported in the user's shell; that pair is
 * never returned, and the client gets the account id as its key instead, which the emulator
 * accepts for the same account.
 */
function emulatorCredentials(accountId: string): {accessKeyId: string; secretAccessKey: string; withheld: boolean} {
    const {accessKeyId, secretAccessKey} = credentialsForAccount(accountId)
    if (EMULATOR_ACCESS_KEY.test(accessKeyId) && !AWS_SECRET_SHAPE.test(secretAccessKey)) {
        return {accessKeyId, secretAccessKey, withheld: false}
    }
    return {accessKeyId: accountId, secretAccessKey: 'test', withheld: true}
}

function aws(endpoint: string, account?: string, region?: string): Omit<ConnectionInfo, 'cloud' | 'endpoint'> {
    const accountId = resolveAccountId(account)
    const awsRegion = resolveRegion(region)
    const {accessKeyId, secretAccessKey, withheld} = emulatorCredentials(accountId)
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
            ...(withheld
                ? ['The server\'s own AWS credentials do not look like emulator credentials, so they are not returned; the account id is the access key here. If the emulator enforces IAM, use a key registered in it.']
                : []),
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
            STORAGE_EMULATOR_HOST: `${new URL(endpoint).protocol}//${host}`,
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
            ...(namespace
                ? []
                : [`Object Storage paths need the namespace, which the emulator names itself: \`oci os ns get\`, or GET ${endpoint.replace(/\/$/, '')}/n/, returns it.`]),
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
    const host = hostOf(endpoint)
    const notes = serverEndpoint !== endpoint
        ? [...parts.notes, `This server reaches the emulator at ${serverEndpoint}; from the user's machine it is ${endpoint}.`]
        : host && !LOOPBACK_HOSTS.has(host)
            ? [...parts.notes, `This is the address this server uses. If ${host} resolves only inside a container network (a Docker Compose service name, for example), code on the user's machine reaches the emulator on its published port on localhost instead; setting FLOCI_CLIENT_HOST=localhost on the server reports that.`]
            : parts.notes
    return {
        cloud,
        endpoint,
        ...(serverEndpoint !== endpoint ? {serverEndpoint} : {}),
        ...parts,
        notes,
    }
}

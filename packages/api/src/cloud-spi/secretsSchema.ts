import type {CloudProvider, FieldSchema, ServiceSchema, TableColumnSchema} from './types'

// The hyphen is escaped so the pattern also compiles under the `v` flag used for
// HTML pattern validation in the browser.
export const SECRET_NAME_PATTERN = '^[0-9A-Za-z\\-]{1,127}$'
export const SECRET_NAME_MESSAGE = 'Use a valid Key Vault secret name: 1-127 letters, numbers, or hyphens.'

const secretsFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

// Key Vault soft-deletes: the deleted namespace is a separate listing, so the view
// state is a facet rather than a status column on the active list.
export const AZURE_SECRET_STATES = ['active', 'deleted'] as const

const azureSecretsFilters: FieldSchema[] = [
    ...secretsFilters,
    {
        name: 'state',
        label: 'View',
        type: 'select',
        required: false,
        defaultValue: 'active',
        options: [
            {label: 'Active secrets', value: 'active'},
            {label: 'Deleted secrets', value: 'deleted'},
        ],
    },
]

// The list endpoint returns base secret identifiers without a version, so a Version
// column would be blank for every row. Versions are surfaced on inspect instead.
const secretsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Secret name'},
    {name: 'status', label: 'Status'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
]

export function azureSecretsSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'secrets',
        displayName: 'Key Vault',
        resourceName: 'secrets',
        fields: [
            {
                name: 'secretName',
                label: 'Secret name',
                type: 'text',
                required: true,
                description: 'Unique Key Vault secret name.',
                validation: {
                    minLength: 1,
                    maxLength: 127,
                    pattern: SECRET_NAME_PATTERN,
                    message: SECRET_NAME_MESSAGE,
                },
            },
            {
                name: 'secretValue',
                label: 'Secret value',
                type: 'password',
                required: true,
                description: 'Value stored in the secret.',
                span: true,
            },
            {
                name: 'contentType',
                label: 'Content type',
                type: 'text',
                required: false,
                description: 'Optional content type, for example application/json.',
            },
        ],
        actions: ['list', 'create', 'update', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List secrets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'update', label: 'Update properties', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete secret (soft-delete)', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'recover', label: 'Recover deleted secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'purgeDeleted', label: 'Purge deleted secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata and versions', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: azureSecretsFilters,
        columns: secretsColumns,
        updateFields: [
            {
                name: 'contentType',
                label: 'Content type',
                type: 'text',
                required: false,
                valuePath: 'metadata.contentType',
                description: 'Changes the properties of the latest version. No new version is created.',
            },
            {
                name: 'enabled',
                label: 'Enabled',
                type: 'select',
                required: false,
                valuePath: 'metadata.enabled',
                description: 'A disabled secret cannot be read until it is enabled again.',
                options: [
                    {label: 'True', value: 'true'},
                    {label: 'False', value: 'false'},
                ],
            },
            {
                name: 'version',
                label: 'Version',
                type: 'text',
                required: false,
                description: 'Optional version ID to update instead of the latest. Required to re-enable a disabled secret that has several versions.',
                validation: {pattern: '^[0-9A-Fa-f]{1,64}$', message: 'Use the hexadecimal version ID listed in the inspector.'},
            },
        ],
    }
}

const awsSecretsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Secret name'},
    {name: 'status', label: 'Status'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
]

const gcpSecretsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
    {name: 'replication', label: 'Replication', path: 'metadata.replication'},
]

export function awsSecretsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'secrets',
        displayName: 'AWS Secrets Manager',
        resourceName: 'secrets',
        fields: [
            {name: 'secretName', label: 'Secret name', type: 'text', required: true},
            {name: 'description', label: 'Description', type: 'text', required: false},
            {
                name: 'secretValue',
                label: 'Secret value',
                // Multi-line, so a pasted PEM or JSON value keeps its line breaks.
                type: 'textarea',
                required: false,
                description: 'Optional initial value. Shown in the console only when you reveal it.',
                span: true,
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        filters: secretsFilters,
        columns: awsSecretsColumns,
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List secrets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'revealValue', label: 'Reveal value', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'setValue', label: 'Set value', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
    }
}

export function gcpSecretsSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'secrets',
        displayName: 'Secret Manager',
        resourceName: 'secrets',
        fields: [
            {
                name: 'secretName',
                label: 'Secret name',
                type: 'text',
                required: true,
                description: 'Letters, numbers, hyphens, and underscores.',
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        filters: secretsFilters,
        columns: gcpSecretsColumns,
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List secrets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete secret', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
    }
}

// OCI Vault secret names: letters, numbers, hyphens, underscores and periods, unique per vault.
export const OCI_SECRET_NAME_PATTERN = '^[A-Za-z0-9._\\-]{1,255}$'
export const OCI_SECRET_NAME_MESSAGE =
    'Use a valid OCI secret name: 1-255 letters, numbers, hyphens, underscores, or periods.'

const ociSecretsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Secret name'},
    {name: 'status', label: 'Lifecycle state', format: 'badge'},
    {name: 'version', label: 'Current version', emptyText: 'No content'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
    {
        name: 'timeOfDeletion',
        label: 'Deletion scheduled for',
        path: 'metadata.timeOfDeletion',
        format: 'datetime',
        emptyText: '-',
    },
]

export function ociSecretsSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'secrets',
        displayName: 'OCI Vault Secrets',
        resourceName: 'secrets',
        fields: [
            {
                name: 'secretName',
                label: 'Secret name',
                type: 'text',
                required: true,
                description: 'Unique within the vault. Letters, numbers, hyphens, underscores, and periods.',
                validation: {
                    minLength: 1,
                    maxLength: 255,
                    pattern: OCI_SECRET_NAME_PATTERN,
                    message: OCI_SECRET_NAME_MESSAGE,
                },
            },
            {
                name: 'vaultId',
                label: 'Vault OCID',
                type: 'text',
                required: true,
                description:
                    'OCID of an ACTIVE vault in the tenancy root compartment (ocid1.vault...). '
                    + 'Create a vault in OCI Vault first; the console never creates one for you.',
                validation: {pattern: '^ocid1\\.vault\\..+$', message: 'Enter a vault OCID (ocid1.vault...).'},
            },
            {
                name: 'keyId',
                label: 'Master encryption key OCID',
                type: 'text',
                required: true,
                description: 'OCID of an ENABLED AES key in that vault (ocid1.key...). OCI encrypts the secret with it.',
                validation: {pattern: '^ocid1\\.key\\..+$', message: 'Enter a key OCID (ocid1.key...).'},
            },
            {
                name: 'secretValue',
                label: 'Secret value',
                type: 'password',
                required: true,
                description: 'Stored as version 1, base64-encoded as OCI requires. Never read back into the console.',
                span: true,
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List secrets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create secret', enabled: true, status: 'available', runtimeRequired: true},
                // OCI has no DELETE for secrets: ScheduleSecretDeletion moves the secret to
                // PENDING_DELETION (30 days out by default) and it stays listed until then.
                {name: 'delete', label: 'Schedule secret deletion', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata and versions', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: secretsFilters,
        columns: ociSecretsColumns,
    }
}

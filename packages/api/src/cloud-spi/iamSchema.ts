import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * IAM holds three different kinds of resource in one category, so the table needs
 * a facet rather than only free-text search: "show me the roles" is not something
 * a search box can express.
 */
export const IAM_KINDS = ['users', 'roles', 'policies'] as const
export type IamKind = (typeof IAM_KINDS)[number]

/** Singular form used for a resource id prefix and the `type` field. */
export const IAM_KIND_SINGULAR = {users: 'user', roles: 'role', policies: 'policy'} as const

export const IAM_NAME_PATTERN = '^[\\w+=,.@\\-]+$'
export const IAM_NAME_MESSAGE = 'Letters, digits and + = , . @ _ - only.'
/** IAM's own limits: a user or role name is at most 64 characters, a policy name 128. */
export const IAM_NAME_MAX_LENGTH: Record<IamKind, number> = {users: 64, roles: 64, policies: 128}
export const IAM_PATH_PATTERN = '^/(?:[!-~]+/)?$'
export const IAM_PATH_MAX_LENGTH = 512
export const IAM_PATH_MESSAGE = 'Use a valid IAM path: begin and end with / and use only printable ASCII characters.'

const iamColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'path', label: 'Path', path: 'metadata.path', emptyText: '/'},
    {name: 'arn', label: 'ARN', path: 'metadata.arn', format: 'code'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

/**
 * `kind` is **API-only today**, and that is a stated choice rather than a gap.
 *
 * `DynamicResourceView` sends only `search`, and nothing in the frontend renders
 * `schema.filters` as controls, so this facet is reachable by calling the API
 * directly and not from the console. Rendering non-search filters is a shared
 * piece of frontend work, every category with a facet needs it, so it belongs
 * in its own PR rather than half-built here, and it is deliberately not blocking
 * the adapter.
 */
const iamFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        description: 'Leave unset to list users, roles and policies together.',
        options: IAM_KINDS.map((value) => ({label: value, value})),
    },
]

const resourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List identities', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: false},
]

export function awsIamSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'identity',
        displayName: 'AWS IAM',
        fields: [
            {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                group: 'Required',
                options: IAM_KINDS.map((value) => ({label: value, value})),
            },
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Up to 64 characters for users and roles, 128 for policies.',
                validation: {
                    pattern: IAM_NAME_PATTERN,
                    minLength: 1,
                    maxLength: IAM_NAME_MAX_LENGTH.policies,
                    message: IAM_NAME_MESSAGE,
                },
            },
            {
                name: 'path',
                label: 'Path',
                type: 'text',
                required: false,
                description: 'Optional IAM path, beginning and ending with /. Defaults to /.',
                validation: {
                    pattern: IAM_PATH_PATTERN,
                    maxLength: IAM_PATH_MAX_LENGTH,
                    message: IAM_PATH_MESSAGE,
                },
            },
            {
                name: 'assumeRolePolicyDocument',
                label: 'Trust Policy (JSON)',
                type: 'text',
                required: false,
                span: true,
                group: 'Roles only',
                description: 'Required when kind is roles. The trust policy that says who may assume the role.',
            },
            {
                name: 'policyDocument',
                label: 'Policy Document (JSON)',
                type: 'text',
                required: false,
                span: true,
                group: 'Policies only',
                description: 'Required when kind is policies.',
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions},
        filters: iamFilters,
        columns: iamColumns,
    }
}

/**
 * OCI Identity holds five kinds of resource, all scoped here to the tenancy
 * (root compartment): its child compartments, users, groups, policies and the
 * regions it is subscribed to.
 */
export const OCI_IDENTITY_KINDS = ['compartments', 'users', 'groups', 'policies', 'regionSubscriptions'] as const
export type OciIdentityKind = (typeof OCI_IDENTITY_KINDS)[number]

export const OCI_IDENTITY_KIND_SINGULAR = {
    compartments: 'compartment',
    users: 'user',
    groups: 'group',
    policies: 'policy',
    regionSubscriptions: 'region subscription',
} as const

/** User names may be email-shaped; the other kinds may not contain `@` or `+`. */
export const OCI_IDENTITY_NAME_PATTERN = '^[A-Za-z0-9._+@\\-]+$'
export const OCI_IDENTITY_NAME_MAX_LENGTH = 100
export const OCI_IDENTITY_NAME_MESSAGE =
    'Up to 100 letters, digits, periods, dashes and underscores. User names may also contain + and @.'
export const OCI_IDENTITY_DESCRIPTION_MAX_LENGTH = 400

const ociIdentityColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'home', label: 'Home region', path: 'metadata.isHomeRegion', emptyText: '-'},
    {name: 'description', label: 'Description', path: 'metadata.description', emptyText: '-'},
    {name: 'ocid', label: 'OCID', path: 'metadata.ocid', format: 'code'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

/** `kind` is API-only today, for the same reason as the AWS IAM facet above. */
const ociIdentityFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        description: 'Leave unset to list every kind together.',
        options: OCI_IDENTITY_KINDS.map((value) => ({label: value, value})),
    },
    {
        name: 'state',
        label: 'View',
        type: 'select',
        required: false,
        defaultValue: 'active',
        options: [
            {label: 'Active resources', value: 'active'},
            {label: 'Deleted compartments', value: 'deleted'},
        ],
    },
]

const ociIdentityResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List identity resources', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'recover', label: 'Recover deleted compartment', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

export function ociIdentitySchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'identity',
        displayName: 'OCI Identity',
        fields: [
            {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                group: 'Required',
                options: OCI_IDENTITY_KINDS.map((value) => ({label: value, value})),
            },
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                visibleWhen: {field: 'kind', notEquals: 'regionSubscriptions'},
                description: 'Unique in the tenancy. Users, groups and policies cannot be renamed later.',
                validation: {
                    pattern: OCI_IDENTITY_NAME_PATTERN,
                    minLength: 1,
                    maxLength: OCI_IDENTITY_NAME_MAX_LENGTH,
                    message: OCI_IDENTITY_NAME_MESSAGE,
                },
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: true,
                group: 'Required',
                visibleWhen: {field: 'kind', notEquals: 'regionSubscriptions'},
                description: 'OCI requires a description for every identity resource.',
                validation: {minLength: 1, maxLength: OCI_IDENTITY_DESCRIPTION_MAX_LENGTH},
            },
            {
                name: 'region',
                label: 'Region',
                type: 'text',
                required: false,
                requiredWhen: {field: 'kind', equals: 'regionSubscriptions'},
                visibleWhen: {field: 'kind', equals: 'regionSubscriptions'},
                group: 'Region subscriptions only',
                description: 'A region of the realm, by key or name, for example PHX or us-phoenix-1.',
            },
            {
                name: 'email',
                label: 'Email',
                type: 'text',
                required: false,
                visibleWhen: {field: 'kind', equals: 'users'},
                group: 'Users only',
                description: 'Optional contact email for the user.',
            },
            {
                name: 'statements',
                label: 'Policy statements',
                type: 'textarea',
                required: false,
                requiredWhen: {field: 'kind', equals: 'policies'},
                visibleWhen: {field: 'kind', equals: 'policies'},
                span: true,
                group: 'Policies only',
                description: 'One statement per line, for example: Allow group Developers to manage buckets in tenancy',
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions: ociIdentityResourceActions},
        filters: ociIdentityFilters,
        columns: ociIdentityColumns,
    }
}

/** Azure's naming rules for a user assigned identity: 3 to 128 letters, digits, hyphens and underscores. */
export const AZURE_IDENTITY_NAME_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_\\-]{2,127}$'
export const AZURE_IDENTITY_NAME_MESSAGE =
    '3 to 128 letters, digits, hyphens and underscores, starting with a letter or digit.'
export const AZURE_IDENTITY_LOCATIONS = ['eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope'] as const

const azureIdentityColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'resourceGroup', label: 'Resource Group', path: 'metadata.resourceGroup'},
    {name: 'region', label: 'Location'},
    {name: 'clientId', label: 'Client ID', path: 'metadata.clientId', format: 'code'},
    {name: 'principalId', label: 'Principal ID', path: 'metadata.principalId', format: 'code'},
]

const azureIdentityFilters: FieldSchema[] = [{name: 'search', label: 'Search', type: 'text', required: false}]

const azureIdentityResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List managed identities', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

export function azureIdentitySchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'identity',
        displayName: 'Managed Identity',
        resourceName: 'identities',
        fields: [
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {
                    pattern: AZURE_IDENTITY_NAME_PATTERN,
                    minLength: 3,
                    maxLength: 128,
                    message: AZURE_IDENTITY_NAME_MESSAGE,
                },
            },
            {
                name: 'resourceGroup',
                label: 'Resource Group',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Must already exist: create one in Resource Groups.',
            },
            {
                name: 'location',
                label: 'Location',
                type: 'select',
                required: false,
                group: 'Optional',
                description: "Defaults to the console's configured location, eastus unless it sets another.",
                options: AZURE_IDENTITY_LOCATIONS.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions: azureIdentityResourceActions},
        filters: azureIdentityFilters,
        columns: azureIdentityColumns,
    }
}

/**
 * GCP IAM holds two kinds of resource here, scoped to the configured project:
 * its service accounts and its custom roles.
 */
export const GCP_IDENTITY_KINDS = ['serviceAccounts', 'roles'] as const
export type GcpIdentityKind = (typeof GCP_IDENTITY_KINDS)[number]

export const GCP_IDENTITY_KIND_SINGULAR = {serviceAccounts: 'serviceAccount', roles: 'role'} as const

/** 6 to 30 characters: a lowercase letter first, then lowercase letters, digits and hyphens, not ending in a hyphen. */
export const GCP_ACCOUNT_ID_PATTERN = '^[a-z][a-z0-9\\-]{4,28}[a-z0-9]$'
export const GCP_ACCOUNT_ID_MESSAGE =
    '6 to 30 characters: lowercase letters, digits and hyphens, starting with a letter and not ending in a hyphen.'
export const GCP_ROLE_ID_PATTERN = '^[A-Za-z0-9_.]{3,64}$'
export const GCP_ROLE_ID_MESSAGE = '3 to 64 letters, digits, periods and underscores.'
export const GCP_ACCOUNT_DISPLAY_NAME_MAX_LENGTH = 100
export const GCP_ACCOUNT_DESCRIPTION_MAX_LENGTH = 256
export const GCP_ROLE_STAGES = ['ALPHA', 'BETA', 'GA', 'DEPRECATED', 'DISABLED', 'EAP'] as const

const gcpIdentityColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'displayName', label: 'Display name', path: 'metadata.displayName', emptyText: '-'},
    {name: 'email', label: 'Email', path: 'metadata.email', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

/** `kind` is API-only today, for the same reason as the AWS IAM facet above. */
const gcpIdentityFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        description: 'Leave unset to list service accounts and custom roles together.',
        options: GCP_IDENTITY_KINDS.map((value) => ({label: value, value})),
    },
]

const gcpIdentityResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List service accounts and custom roles', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'update', label: 'Enable or disable service account', enabled: true, status: 'available', runtimeRequired: true, excludedTypes: ['role']},
]

export function gcpIdentitySchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'identity',
        displayName: 'Cloud IAM',
        fields: [
            {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                group: 'Required',
                defaultValue: 'serviceAccounts',
                options: GCP_IDENTITY_KINDS.map((value) => ({label: value, value})),
            },
            {
                name: 'accountId',
                label: 'Service account ID',
                type: 'text',
                required: false,
                requiredWhen: {field: 'kind', equals: 'serviceAccounts'},
                visibleWhen: {field: 'kind', equals: 'serviceAccounts'},
                group: 'Required',
                description: 'Becomes the email prefix. It cannot be changed later.',
                validation: {pattern: GCP_ACCOUNT_ID_PATTERN, minLength: 6, maxLength: 30, message: GCP_ACCOUNT_ID_MESSAGE},
            },
            {
                name: 'displayName',
                label: 'Display name',
                type: 'text',
                required: false,
                visibleWhen: {field: 'kind', equals: 'serviceAccounts'},
                validation: {maxLength: GCP_ACCOUNT_DISPLAY_NAME_MAX_LENGTH},
            },
            {
                name: 'roleId',
                label: 'Role ID',
                type: 'text',
                required: false,
                requiredWhen: {field: 'kind', equals: 'roles'},
                visibleWhen: {field: 'kind', equals: 'roles'},
                group: 'Required',
                description: 'A deleted role keeps its ID reserved, so it cannot be created again.',
                validation: {pattern: GCP_ROLE_ID_PATTERN, minLength: 3, maxLength: 64, message: GCP_ROLE_ID_MESSAGE},
            },
            {
                name: 'title',
                label: 'Title',
                type: 'text',
                required: false,
                requiredWhen: {field: 'kind', equals: 'roles'},
                visibleWhen: {field: 'kind', equals: 'roles'},
                group: 'Required',
                validation: {minLength: 1, maxLength: 100},
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                validation: {maxLength: GCP_ACCOUNT_DESCRIPTION_MAX_LENGTH},
            },
            {
                name: 'includedPermissions',
                label: 'Permissions',
                type: 'textarea',
                required: false,
                visibleWhen: {field: 'kind', equals: 'roles'},
                span: true,
                group: 'Roles only',
                description: 'One permission per line, for example: storage.buckets.get',
            },
            {
                name: 'stage',
                label: 'Launch stage',
                type: 'select',
                required: false,
                visibleWhen: {field: 'kind', equals: 'roles'},
                group: 'Roles only',
                defaultValue: 'GA',
                options: GCP_ROLE_STAGES.map((value) => ({label: value, value})),
            },
        ],
        updateFields: [{name: 'disabled', label: 'State', type: 'select', required: true, valuePath: 'metadata.disabled', description: 'Enable or disable a service account.', options: [{value: 'false', label: 'Enabled'}, {value: 'true', label: 'Disabled'}]}],
        actions: ['list', 'create', 'delete', 'inspect', 'update'],
        capabilities: {resourceActions: gcpIdentityResourceActions},
        filters: gcpIdentityFilters,
        columns: gcpIdentityColumns,
    }
}

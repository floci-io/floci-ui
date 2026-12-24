import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * OCI Organizations holds five kinds of read-only record, all scoped to the
 * tenancy: the organization itself, its member tenancies, the links between the
 * parent and each child, and the invitations the tenancy sent or received.
 */
export const OCI_ORGANIZATIONS_KINDS = [
    'organizations',
    'tenancies',
    'links',
    'senderInvitations',
    'recipientInvitations',
] as const
export type OciOrganizationsKind = (typeof OCI_ORGANIZATIONS_KINDS)[number]

/** The singular name a row shows in its Kind column. */
export const OCI_ORGANIZATIONS_KIND_LABEL = {
    organizations: 'Organization',
    tenancies: 'Tenancy',
    links: 'Link',
    senderInvitations: 'Sent invitation',
    recipientInvitations: 'Received invitation',
} as const

const OCI_ORGANIZATIONS_FILTER_LABEL: Record<OciOrganizationsKind, string> = {
    organizations: 'Organizations',
    tenancies: 'Tenancies',
    links: 'Links',
    senderInvitations: 'Sent invitations',
    recipientInvitations: 'Received invitations',
}

const ociOrganizationsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'role', label: 'Role', path: 'metadata.role', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
    {name: 'ocid', label: 'OCID', path: 'metadata.ocid', format: 'code'},
]

const ociOrganizationsFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        description: 'Leave unset to list organizations, tenancies, links and invitations together.',
        options: OCI_ORGANIZATIONS_KINDS.map((value) => ({label: OCI_ORGANIZATIONS_FILTER_LABEL[value], value})),
    },
]

const ociOrganizationsResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List organization records', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect organization record', enabled: true, status: 'available', runtimeRequired: true},
]

export function ociOrganizationsSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'organizations',
        displayName: 'OCI Organizations',
        fields: [],
        actions: ['list', 'inspect'],
        capabilities: {resourceActions: ociOrganizationsResourceActions},
        filters: ociOrganizationsFilters,
        columns: ociOrganizationsColumns,
        notice: 'Read only. Child tenancies and invitations are created through the Organizations API.',
    }
}

export const AWS_ORGANIZATIONS_RESOURCE_TYPES = ['organization', 'organizationalUnit', 'account'] as const
export type AwsOrganizationsResourceType = (typeof AWS_ORGANIZATIONS_RESOURCE_TYPES)[number]

export const AWS_ORGANIZATIONS_FEATURE_SETS = ['ALL', 'CONSOLIDATED_BILLING'] as const


/**
 * The organization, its organizational units and member accounts, and the account
 * creation requests share one list, told apart by `Kind`. The parent column ties
 * each unit and account to the root or unit that holds it.
 */
const awsOrganizationsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'email', label: 'Email', path: 'metadata.email', emptyText: '-'},
    {name: 'parentId', label: 'Parent', path: 'metadata.parentId', format: 'code', emptyText: '-'},
    {name: 'createdAt', label: 'Created / joined', format: 'datetime'},
    {name: 'id', label: 'Id', format: 'code'},
]

/**
 * Closing an account, moving accounts, policies and invitations are not offered:
 * this first slice is the organization tree, its accounts and the creation
 * requests.
 */
export function awsOrganizationsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'organizations',
        displayName: 'Organizations',
        fields: [
            {
                name: 'resourceType',
                label: 'Resource type',
                type: 'select',
                required: true,
                defaultValue: 'organization',
                description: 'Create the organization first: units and accounts belong to it.',
                options: [
                    {label: 'Organization', value: 'organization'},
                    {label: 'Organizational unit', value: 'organizationalUnit'},
                    {label: 'Account', value: 'account'},
                ],
            },
            {
                name: 'featureSet',
                label: 'Feature set',
                type: 'select',
                required: false,
                defaultValue: 'ALL',
                visibleWhen: {field: 'resourceType', equals: 'organization'},
                options: [
                    {label: 'All features', value: 'ALL'},
                    {label: 'Consolidated billing only', value: 'CONSOLIDATED_BILLING'},
                ],
            },
            {
                name: 'unitName',
                label: 'Unit name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'organizationalUnit'},
                visibleWhen: {field: 'resourceType', equals: 'organizationalUnit'},
                description: 'Up to 128 characters.',
                validation: {minLength: 1, maxLength: 128},
            },
            {
                name: 'parentId',
                label: 'Parent',
                type: 'text',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'organizationalUnit'},
                description: 'Id of the root or of a unit. Leave empty for the root.',
            },
            {
                name: 'accountName',
                label: 'Account name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'account'},
                visibleWhen: {field: 'resourceType', equals: 'account'},
                description: 'Up to 50 characters.',
                validation: {minLength: 1, maxLength: 50},
            },
            {
                name: 'email',
                label: 'Email',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'account'},
                visibleWhen: {field: 'resourceType', equals: 'account'},
                description: 'The address of the account owner, 6 to 64 characters.',
                validation: {minLength: 6, maxLength: 64},
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List the organization, units, accounts and requests', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create organization, unit or account', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect organization, unit, account or request', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete organizational unit', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsOrganizationsColumns,
    }
}

/**
 * Azure's rule for a management group name, as the runtime states it: ASCII letters,
 * digits, hyphens, underscores, parentheses and periods, 90 characters at most.
 */
// "." and ".." are path steps once they reach the URL, so they cannot name a group.
export const AZURE_MANAGEMENT_GROUP_NAME_PATTERN = '^(?!\\.{1,2}$)[A-Za-z0-9_.\\(\\)\\-]{1,90}$'
export const AZURE_MANAGEMENT_GROUP_NAME_MESSAGE =
    '1 to 90 ASCII letters, digits, hyphens, underscores, parentheses and periods.'

const azureManagementGroupsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'displayName', label: 'Display name', path: 'metadata.displayName', emptyText: '-'},
    {name: 'tenantId', label: 'Tenant', path: 'metadata.tenantId', format: 'code'},
]

/**
 * The management groups of the tenant, the tenant root group included. Placing
 * subscriptions and moving a group are not offered: this slice is the hierarchy
 * itself, and the inspector shows the parent, the children and the subscriptions.
 */
export function azureManagementGroupsSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'organizations',
        displayName: 'Management Groups',
        resourceName: 'management groups',
        fields: [
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {
                    pattern: AZURE_MANAGEMENT_GROUP_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 90,
                    message: AZURE_MANAGEMENT_GROUP_NAME_MESSAGE,
                },
            },
            {
                name: 'displayName',
                label: 'Display name',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Defaults to the name.',
            },
            {
                name: 'parent',
                label: 'Parent',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Name of the parent management group. Leave empty for the tenant root group.',
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List management groups', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create management group', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect management group', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete management group', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: azureManagementGroupsColumns,
        notice: 'The tenant root group cannot be deleted, and a group must be empty to be deleted.',
    }
}

export const GCP_PROJECT_ID_PATTERN = '^[a-z][a-z0-9\\-]{4,28}[a-z0-9]$'
export const GCP_PROJECT_ID_MESSAGE =
    '6 to 30 lowercase letters, digits or hyphens. It starts with a letter and cannot end with a hyphen.'
export const GCP_PROJECT_NAME_PATTERN = '^[A-Za-z0-9\'"! \\-]{4,30}$'
export const GCP_PROJECT_NAME_MESSAGE = '4 to 30 letters, digits, hyphens, quotes, spaces or exclamation points.'
export const GCP_PROJECT_PARENT_TYPES = ['organization', 'folder'] as const
export const GCP_PROJECT_STATES = ['ACTIVE', 'DELETE_REQUESTED'] as const

const gcpProjectColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'projectId', label: 'Project ID', path: 'metadata.projectId', format: 'code'},
    {name: 'projectNumber', label: 'Number', path: 'metadata.projectNumber', format: 'code'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'parent', label: 'Parent', path: 'metadata.parent', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const gcpProjectFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'state',
        label: 'State',
        type: 'select',
        required: false,
        description: 'Leave unset to list active projects and those pending deletion together.',
        options: [
            {label: 'Active', value: 'ACTIVE'},
            {label: 'Delete requested', value: 'DELETE_REQUESTED'},
        ],
    },
]

/**
 * Cloud Resource Manager v1 projects. A delete only marks the project
 * `DELETE_REQUESTED`, and the runtime never purges it, so it stays listed and can
 * be recovered. Updating a project and walking its ancestry are not offered.
 */
export function gcpResourceManagerSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'organizations',
        displayName: 'Projects',
        resourceName: 'projects',
        fields: [
            {
                name: 'projectId',
                label: 'Project ID',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Permanent. A deleted project keeps its ID, so it cannot be reused.',
                validation: {
                    pattern: GCP_PROJECT_ID_PATTERN,
                    minLength: 6,
                    maxLength: 30,
                    message: GCP_PROJECT_ID_MESSAGE,
                },
            },
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Defaults to the project ID.',
                validation: {pattern: GCP_PROJECT_NAME_PATTERN, minLength: 4, maxLength: 30, message: GCP_PROJECT_NAME_MESSAGE},
            },
            {
                name: 'labels',
                label: 'Labels',
                type: 'textarea',
                required: false,
                group: 'Optional',
                description: 'One key=value per line. Keys and values use lowercase letters, digits, hyphens and underscores.',
            },
            {
                name: 'parentType',
                label: 'Parent type',
                type: 'select',
                required: false,
                group: 'Optional',
                defaultValue: 'none',
                options: [
                    {label: 'No parent', value: 'none'},
                    ...GCP_PROJECT_PARENT_TYPES.map((value) => ({label: value, value})),
                ],
            },
            {
                name: 'parentId',
                label: 'Parent ID',
                type: 'text',
                required: false,
                requiredWhen: {field: 'parentType', notEquals: 'none'},
                visibleWhen: {field: 'parentType', notEquals: 'none'},
                group: 'Optional',
                description: 'The numeric ID of the organization or folder.',
                validation: {pattern: '^[0-9]{1,30}$', message: 'Digits only.'},
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List projects', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create project', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect project', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete project', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'recover', label: 'Recover project pending deletion', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: gcpProjectFilters,
        columns: gcpProjectColumns,
        notice: 'A deleted project stays listed as DELETE_REQUESTED and can be recovered. The default project cannot be deleted here.',
    }
}

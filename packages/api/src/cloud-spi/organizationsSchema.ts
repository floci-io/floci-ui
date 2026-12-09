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

import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/** The two child collections a rule holds, in the order the console lists them. */
export const OCI_GOVERNANCE_INCLUSION_CRITERIA = 'inclusionCriteria'
export const OCI_GOVERNANCE_TENANCY_ATTACHMENTS = 'tenancyAttachments'

/** Rule types the Governance Rules API defines; only the first is enforced by Floci-OCI. */
export const OCI_GOVERNANCE_RULE_TYPES = ['ALLOWED_REGIONS', 'QUOTA', 'TAG'] as const

const ociGovernanceColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Type', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
    {name: 'ocid', label: 'OCID', path: 'metadata.ocid', format: 'code'},
]

const ociGovernanceFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

const ociGovernanceResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List governance rules', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect governance rule', enabled: true, status: 'available', runtimeRequired: true},
]

export function ociGovernanceSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'governance',
        displayName: 'OCI Governance Rules',
        fields: [],
        actions: ['list', 'inspect'],
        capabilities: {
            resourceActions: ociGovernanceResourceActions,
            // A rule holds two fixed collections: its inclusion criteria and its tenancy attachments.
            collectionActions: [
                {name: 'list', label: 'List rule collections', enabled: true, status: 'available', runtimeRequired: true},
            ],
            itemActions: [
                {name: 'list', label: 'List inclusion criteria and tenancy attachments', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: ociGovernanceFilters,
        columns: ociGovernanceColumns,
        notice: 'Read only. Floci-OCI enforces ALLOWED_REGIONS rules only. QUOTA and TAG rules are stored and listed but have no effect.',
    }
}

/**
 * Azure's naming rule for a policy definition or assignment, kept to the characters
 * every scope accepts: letters, digits, underscores, hyphens and parentheses.
 */
export const AZURE_POLICY_NAME_PATTERN = '^[A-Za-z0-9_\\(\\)\\-]{1,64}$'
export const AZURE_POLICY_NAME_MESSAGE = '1 to 64 letters, digits, underscores, hyphens and parentheses.'
export const AZURE_POLICY_KINDS = ['definition', 'assignment'] as const
export const AZURE_POLICY_ENFORCEMENT_MODES = ['Default', 'DoNotEnforce'] as const

const azurePolicyColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'displayName', label: 'Display name', path: 'metadata.displayName', emptyText: '-'},
    {name: 'scope', label: 'Scope', path: 'metadata.scope', format: 'code', emptyText: '-'},
    {name: 'enforcementMode', label: 'Enforcement', path: 'metadata.enforcementMode', format: 'badge', emptyText: '-'},
]

const azurePolicyFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        options: [
            {label: 'All', value: ''},
            {label: 'Definitions', value: 'definition'},
            {label: 'Assignments', value: 'assignment'},
        ],
    },
]

const azurePolicyResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List policy definitions and assignments', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

const ifDefinition = {field: 'kind', equals: 'definition'}
const ifAssignment = {field: 'kind', equals: 'assignment'}

/**
 * Custom policy definitions and the assignments of them, in one list told apart by
 * `Kind`. Floci-AZ seeds no built-in definitions, so only custom ones are offered.
 */
export function azurePolicySchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'governance',
        displayName: 'Azure Policy',
        resourceName: 'policies',
        fields: [
            {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                defaultValue: 'definition',
                options: [
                    {label: 'Policy definition', value: 'definition'},
                    {label: 'Policy assignment', value: 'assignment'},
                ],
            },
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                validation: {
                    pattern: AZURE_POLICY_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 64,
                    message: AZURE_POLICY_NAME_MESSAGE,
                },
            },
            {name: 'displayName', label: 'Display name', type: 'text', required: false},
            {name: 'description', label: 'Description', type: 'textarea', required: false, span: true},
            {
                name: 'mode',
                label: 'Mode',
                type: 'select',
                required: false,
                defaultValue: 'Indexed',
                description: 'Indexed evaluates resources that support tags and location. All evaluates every resource.',
                options: [
                    {label: 'Indexed', value: 'Indexed'},
                    {label: 'All', value: 'All'},
                ],
                visibleWhen: ifDefinition,
            },
            {
                name: 'policyRule',
                label: 'Policy rule',
                type: 'textarea',
                required: false,
                requiredWhen: ifDefinition,
                span: true,
                description: 'JSON with an "if" condition and a "then" block that names an "effect".',
                visibleWhen: ifDefinition,
            },
            {
                name: 'definitionParameters',
                label: 'Parameters',
                type: 'textarea',
                required: false,
                span: true,
                description: 'Optional. The JSON parameter schema the rule refers to.',
                visibleWhen: ifDefinition,
            },
            {
                name: 'definition',
                label: 'Policy definition',
                type: 'text',
                required: false,
                requiredWhen: ifAssignment,
                description: 'The name of a custom policy definition, or its full resource id.',
                visibleWhen: ifAssignment,
            },
            {
                name: 'resourceGroup',
                label: 'Resource group',
                type: 'text',
                required: false,
                description: 'Optional. Leave empty to assign at the subscription.',
                visibleWhen: ifAssignment,
            },
            {
                name: 'enforcementMode',
                label: 'Enforcement mode',
                type: 'select',
                required: false,
                defaultValue: 'Default',
                options: AZURE_POLICY_ENFORCEMENT_MODES.map((value) => ({label: value, value})),
                visibleWhen: ifAssignment,
            },
            {
                name: 'parameters',
                label: 'Parameter values',
                type: 'textarea',
                required: false,
                span: true,
                description: 'Optional JSON object of parameter names and values, for example {"allowed": "eastus"}.',
                visibleWhen: ifAssignment,
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions: azurePolicyResourceActions},
        filters: azurePolicyFilters,
        columns: azurePolicyColumns,
        notice: 'Custom definitions and their assignments only. Floci-AZ seeds no built-in definitions and checks a rule\'s shape, not its aliases or parameters. A definition that an assignment still uses cannot be deleted.',
    }
}

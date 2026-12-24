import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

export const AZURE_ROLE_PRINCIPAL_TYPES = ['User', 'Group', 'ServicePrincipal', 'ForeignGroup', 'Device'] as const
export const AZURE_GUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const AZURE_GUID_MESSAGE = 'A GUID, for example 11111111-1111-1111-1111-111111111111.'

const azureAuthorizationColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'role', label: 'Role', path: 'metadata.roleName', emptyText: '-'},
    {name: 'principalId', label: 'Principal', path: 'metadata.principalId', format: 'code', emptyText: '-'},
    {name: 'principalType', label: 'Principal type', path: 'metadata.principalType', format: 'badge', emptyText: '-'},
    {name: 'scope', label: 'Scope', path: 'metadata.scope', format: 'code', emptyText: '-'},
]

const azureAuthorizationFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        options: [
            {label: 'All', value: ''},
            {label: 'Role assignments', value: 'roleAssignment'},
            {label: 'Role definitions', value: 'roleDefinition'},
        ],
    },
]

const azureAuthorizationResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List role assignments and definitions', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Assign a role', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete role assignment', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * Azure RBAC: the role assignments Floci-AZ stores and the built-in role definitions it
 * serves, in one list told apart by `Kind`. The form makes assignments only: the
 * definitions are Azure's own, and custom ones are not implemented by the runtime.
 */
export function azureAuthorizationSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'authorization',
        displayName: 'Azure Role Assignments',
        resourceName: 'role assignments',
        fields: [
            {
                name: 'role',
                label: 'Role',
                type: 'select',
                required: true,
                optionsFrom: 'roleDefinition',
                description: 'One of Azure\'s built-in roles.',
            },
            {
                name: 'principalId',
                label: 'Principal object id',
                type: 'text',
                required: true,
                validation: {pattern: AZURE_GUID_PATTERN, message: AZURE_GUID_MESSAGE},
            },
            {
                name: 'principalType',
                label: 'Principal type',
                type: 'select',
                required: false,
                description: 'Optional. Left empty, the runtime resolves it from the directory.',
                options: [{label: 'Resolve from directory', value: ''}, ...AZURE_ROLE_PRINCIPAL_TYPES.map((value) => ({label: value, value}))],
            },
            {
                name: 'resourceGroup',
                label: 'Resource group',
                type: 'text',
                required: false,
                description: 'Optional. Leave empty to assign at the subscription.',
            },
            {
                name: 'name',
                label: 'Assignment name',
                type: 'text',
                required: false,
                description: 'Optional GUID. A new one is generated when empty.',
                validation: {pattern: AZURE_GUID_PATTERN, message: AZURE_GUID_MESSAGE},
            },
            {name: 'description', label: 'Description', type: 'textarea', required: false, span: true},
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions: azureAuthorizationResourceActions},
        filters: azureAuthorizationFilters,
        columns: azureAuthorizationColumns,
        notice: 'Assignments are stored, not enforced: Floci-AZ evaluates no role, so an assignment grants nothing and its absence denies nothing. Built-in role definitions are read only.',
    }
}

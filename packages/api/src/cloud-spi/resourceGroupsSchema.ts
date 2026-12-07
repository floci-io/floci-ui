import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * Azure's naming rule for a resource group: 1 to 90 letters, digits, underscores,
 * hyphens, periods and parentheses, not ending in a period.
 */
export const AZURE_RESOURCE_GROUP_NAME_PATTERN = '^[\\w.\\(\\)\\-]{0,89}[\\w\\(\\)\\-]$'
export const AZURE_RESOURCE_GROUP_NAME_MESSAGE =
    '1 to 90 letters, digits, underscores, hyphens, periods and parentheses, not ending in a period.'
export const AZURE_RESOURCE_GROUP_LOCATIONS = ['eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope'] as const

const columns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'region', label: 'Location'},
    {name: 'provisioningState', label: 'State', path: 'metadata.provisioningState'},
]

const filters: FieldSchema[] = [{name: 'search', label: 'Search', type: 'text', required: false}]

const resourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List resource groups', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * The resource groups of the subscription. Every other Azure service in the console
 * asks for a group that already exists, so this is where one is made.
 */
export function azureResourceGroupsSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'resourcegroups',
        displayName: 'Resource Groups',
        resourceName: 'resource groups',
        fields: [
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {
                    pattern: AZURE_RESOURCE_GROUP_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 90,
                    message: AZURE_RESOURCE_GROUP_NAME_MESSAGE,
                },
            },
            {
                name: 'location',
                label: 'Location',
                type: 'select',
                required: false,
                group: 'Optional',
                description: "Defaults to the console's configured location, eastus unless it sets another.",
                options: AZURE_RESOURCE_GROUP_LOCATIONS.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions},
        filters,
        columns,
    }
}

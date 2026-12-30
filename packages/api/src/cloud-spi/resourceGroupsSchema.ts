import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * Azure's naming rule for a resource group: 1 to 90 letters, digits, underscores,
 * hyphens, periods and parentheses, not ending in a period.
 */
export const AZURE_RESOURCE_GROUP_NAME_PATTERN = '^[\\w.\\(\\)\\-]{0,89}[\\w\\(\\)\\-]$'
export const AZURE_RESOURCE_GROUP_NAME_MESSAGE =
    '1 to 90 letters, digits, underscores, hyphens, periods and parentheses, not ending in a period.'
export const AZURE_RESOURCE_GROUP_LOCATIONS = ['eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope'] as const

/**
 * AWS's naming rule for a resource group: 1 to 300 letters, digits, hyphens,
 * periods and underscores. A name that starts with AWS, in any case, is reserved.
 *
 * The console also refuses `.` and `..`. A group is addressed by its name in the
 * resource URL, where both are dot segments that the browser removes, so such a
 * group could be created here but never inspected or deleted.
 */
export const AWS_RESOURCE_GROUP_NAME_PATTERN = '^(?![aA][wW][sS])(?!\\.{1,2}$)[a-zA-Z0-9_.\\-]{1,300}$'
export const AWS_RESOURCE_GROUP_NAME_MESSAGE =
    '1 to 300 letters, digits, hyphens, periods and underscores, not starting with AWS. A name of only one or two periods is not allowed.'
/** CreateGroup's rule for a description. */
export const AWS_RESOURCE_GROUP_DESCRIPTION_PATTERN = '^[\\sa-zA-Z0-9_.\\-]{0,1024}$'
export const AWS_RESOURCE_GROUP_DESCRIPTION_MESSAGE =
    'Up to 1024 letters, digits, spaces, hyphens, periods and underscores.'
/** The longest tag key and tag value AWS allows. */
export const AWS_TAG_KEY_MAX_LENGTH = 128
export const AWS_TAG_VALUE_MAX_LENGTH = 256
/**
 * The longest query CreateGroup accepts, in characters: the length limit of
 * ResourceQuery.Query in the AWS API model, which Floci checks too. It caps the
 * serialized tag query, so tag values that are each valid can exceed it together.
 */
export const AWS_RESOURCE_GROUP_QUERY_MAX_LENGTH = 4096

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

const awsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'description', label: 'Description', path: 'metadata.description', emptyText: '-'},
    {name: 'arn', label: 'ARN', path: 'metadata.arn', format: 'code'},
]

const awsResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List resource groups', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create tag-query group', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * The resource groups of the account and Region. A tag-query group holds the
 * resources whose tags match its query, so the console creates one from a tag
 * key and its values, and inspect lists what the query matches now.
 */
export function awsResourceGroupsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'resourcegroups',
        displayName: 'Resource Groups',
        resourceName: 'resource groups',
        fields: [
            {
                name: 'name',
                label: 'Group name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {
                    pattern: AWS_RESOURCE_GROUP_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 300,
                    message: AWS_RESOURCE_GROUP_NAME_MESSAGE,
                },
            },
            {
                name: 'tagKey',
                label: 'Tag key',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'The group holds the resources tagged with this key.',
                validation: {minLength: 1, maxLength: AWS_TAG_KEY_MAX_LENGTH},
            },
            {
                name: 'tagValues',
                label: 'Tag values',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Comma-separated. A resource matches when its tag has one of them. Leave empty to match any value. '
                    + `The key and values must fit in a query of ${AWS_RESOURCE_GROUP_QUERY_MAX_LENGTH} characters.`,
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                group: 'Optional',
                validation: {
                    pattern: AWS_RESOURCE_GROUP_DESCRIPTION_PATTERN,
                    maxLength: 1024,
                    message: AWS_RESOURCE_GROUP_DESCRIPTION_MESSAGE,
                },
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions: awsResourceActions},
        filters,
        columns: awsColumns,
    }
}

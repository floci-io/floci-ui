import type {ServiceSchema, TableColumnSchema} from './types'

export const AWS_GLUE_RESOURCE_TYPES = ['database', 'table'] as const

/** Database and table names: ids join them with a slash, so neither may hold one. */
export const AWS_GLUE_NAME_PATTERN = '^[A-Za-z0-9_\\-]{1,255}$'
export const AWS_GLUE_NAME_MESSAGE = 'Use 1-255 letters, numbers, hyphens, or underscores.'

/**
 * Databases and their tables share one list, told apart by `Kind`: a table cannot
 * exist without a database, and the database column ties each table to its parent.
 */
const awsGlueColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'database', label: 'Database', path: 'metadata.database'},
    {name: 'tableType', label: 'Table type', path: 'metadata.tableType', format: 'badge'},
    {name: 'dataFormat', label: 'Format', path: 'metadata.dataFormat', format: 'badge'},
    {name: 'location', label: 'Location', path: 'metadata.location'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

/**
 * Creating a table, partitions and table versions are not offered: this first
 * slice is the database and table inventory plus the schema inspector.
 */
export function awsGlueSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'datacatalog',
        displayName: 'Glue',
        fields: [
            {
                name: 'name',
                label: 'Database name',
                type: 'text',
                required: true,
                description: AWS_GLUE_NAME_MESSAGE,
                validation: {minLength: 1, maxLength: 255, pattern: AWS_GLUE_NAME_PATTERN, message: AWS_GLUE_NAME_MESSAGE},
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                description: 'Up to 2048 characters.',
                validation: {maxLength: 2048},
            },
            {
                name: 'locationUri',
                label: 'Location',
                type: 'text',
                required: false,
                span: true,
                description: 'Where the tables of this database live, for example s3://my-bucket/data/.',
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List databases and tables', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create database', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect database or table', enabled: true, status: 'available', runtimeRequired: true},
                {
                    name: 'delete',
                    label: 'Delete database or table',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsGlueColumns,
    }
}

import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * Pipe names: 1-64 letters, numbers, periods, hyphens or underscores, as CreatePipe documents.
 * `.` and `..` match that pattern but cannot be addressed in a URL path, so they are left out.
 */
export const AWS_PIPE_NAME_PATTERN = '^(?!\\.{1,2}$)[\\.\\-_A-Za-z0-9]{1,64}$'
export const AWS_PIPE_NAME_MESSAGE = 'Use 1-64 letters, numbers, periods, hyphens, or underscores, and not only periods.'

export const AWS_PIPE_DESIRED_STATES = ['RUNNING', 'STOPPED']

const awsPipesColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'desiredState', label: 'Desired state', path: 'metadata.desiredState', format: 'badge'},
    {name: 'source', label: 'Source', path: 'metadata.source', format: 'code', emptyText: '-'},
    {name: 'target', label: 'Target', path: 'metadata.target', format: 'code', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const awsPipesActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List pipes', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create pipe', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect pipe', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete pipe', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'start', label: 'Start', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'stop', label: 'Stop', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * EventBridge Pipes through Floci core. The console creates a pipe from a
 * source ARN, a target ARN and a role ARN, with an optional enrichment, and
 * starts, stops and deletes it. Inspect shows the source, enrichment and target
 * with their parameters. Updating a pipe, tags, logging and the source and
 * target parameter blocks are not offered. Floci applies an enrichment only for
 * a Lambda function on an SQS or DynamoDB stream source.
 */
export function awsPipesSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'pipes',
        displayName: 'EventBridge Pipes',
        fields: [
            {
                name: 'name',
                label: 'Pipe name',
                type: 'text',
                required: true,
                description: AWS_PIPE_NAME_MESSAGE,
                validation: {minLength: 1, maxLength: 64, pattern: AWS_PIPE_NAME_PATTERN, message: AWS_PIPE_NAME_MESSAGE},
            },
            {
                name: 'source',
                label: 'Source ARN',
                type: 'text',
                required: true,
                description: 'An SQS queue, Kinesis stream or DynamoDB stream ARN. Kafka sources need parameters the console does not offer.',
            },
            {
                name: 'target',
                label: 'Target ARN',
                type: 'text',
                required: true,
                description: 'A Lambda function, SQS standard queue, SNS topic or event bus ARN. Kinesis streams, FIFO queues and the other targets need parameters the console does not offer.',
            },
            {name: 'roleArn', label: 'Role ARN', type: 'text', required: true, description: 'The role the pipe assumes.'},
            {
                name: 'enrichment',
                label: 'Enrichment ARN',
                type: 'text',
                required: false,
                description: 'Optional. Floci applies a Lambda enrichment on SQS and DynamoDB stream sources.',
            },
            {
                name: 'desiredState',
                label: 'Desired state',
                type: 'select',
                required: true,
                defaultValue: AWS_PIPE_DESIRED_STATES[0],
                options: AWS_PIPE_DESIRED_STATES.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: awsPipesActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsPipesColumns,
    }
}

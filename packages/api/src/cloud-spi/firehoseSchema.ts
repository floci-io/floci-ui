import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

const BUCKET_NAME_PATTERN = '^[a-z0-9][a-z0-9.\\-]{1,61}[a-z0-9]$'
const ROLE_ARN_PATTERN = '^arn:aws[a-z\\-]*:iam::\\d{12}:role/.+$'

const firehoseColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Delivery stream'},
    {name: 'status', label: 'Status', format: 'badge'},
    {name: 'source', label: 'Source', path: 'metadata.deliveryStreamType'},
    {name: 'destination', label: 'Destination', path: 'metadata.destinationType', emptyText: '-'},
    {name: 'bucket', label: 'Bucket', path: 'metadata.bucketName', emptyText: '-'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
]

const firehoseActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List delivery streams', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create delivery stream', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect delivery stream', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete delivery stream', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'putMessages', label: 'Put records', enabled: true, status: 'available', runtimeRequired: true},
]

/** Data Firehose delivery streams with an S3 destination, the one the console can create. */
export function awsFirehoseSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'firehose',
        displayName: 'Data Firehose',
        resourceName: 'delivery streams',
        fields: [
            {
                name: 'name',
                label: 'Delivery stream name',
                type: 'text',
                required: true,
                description: '1-64 letters, numbers, underscores, hyphens, or periods.',
                validation: {
                    pattern: '^[A-Za-z0-9_.\\-]+$',
                    minLength: 1,
                    maxLength: 64,
                    message: 'Use 1-64 letters, numbers, underscores, hyphens, or periods.',
                },
            },
            {
                name: 'bucketName',
                label: 'S3 bucket',
                type: 'text',
                required: true,
                description: 'Name of the bucket records are delivered to.',
                validation: {pattern: BUCKET_NAME_PATTERN, message: 'Use a valid S3 bucket name.'},
            },
            {
                name: 'roleArn',
                label: 'IAM role ARN',
                type: 'text',
                required: true,
                description: 'The role Firehose assumes to write to the bucket, such as arn:aws:iam::000000000000:role/firehose-delivery.',
                validation: {pattern: ROLE_ARN_PATTERN, message: 'Must be an IAM role ARN.'},
            },
            {
                name: 'prefix',
                label: 'Object key prefix',
                type: 'text',
                required: false,
                description: 'Optional prefix for delivered objects, such as logs/.',
            },
            {
                name: 'sizeInMBs',
                label: 'Buffer size (MiB)',
                type: 'text',
                required: false,
                description: 'Between 1 and 128. Defaults to 5.',
                validation: {pattern: '^(?:[1-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$', message: 'Use a whole number between 1 and 128.'},
            },
            {
                name: 'intervalInSeconds',
                label: 'Buffer interval (seconds)',
                type: 'text',
                required: false,
                description: 'Between 0 and 900. Defaults to 300.',
                validation: {pattern: '^(?:[0-9]|[1-9][0-9]|[1-8][0-9]{2}|900)$', message: 'Use a whole number between 0 and 900.'},
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: firehoseActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: firehoseColumns,
    }
}

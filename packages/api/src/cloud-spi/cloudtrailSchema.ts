import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/** Trails and the events of the event history share one table; the kind filter narrows it to one of them. */
export const AWS_CLOUDTRAIL_KINDS = ['trails', 'events'] as const
export type AwsCloudTrailKind = (typeof AWS_CLOUDTRAIL_KINDS)[number]

/**
 * Trail names as CreateTrail documents them: 3 to 128 ASCII letters, numbers,
 * periods, underscores or hyphens, starting and ending with a letter or number,
 * with no two of the separators side by side and not in IP address format.
 */
export const AWS_CLOUDTRAIL_TRAIL_NAME_PATTERN = '^(?!\\d+\\.\\d+\\.\\d+\\.\\d+$)[A-Za-z0-9]+(?:[._\\-][A-Za-z0-9]+)*$'
export const AWS_CLOUDTRAIL_TRAIL_NAME_MESSAGE =
    'Use 3 to 128 letters, numbers, periods, underscores, or hyphens, starting and ending with a letter or number, with no two separators in a row and not an IP address.'

/**
 * S3 bucket names: 3 to 63 lowercase letters, numbers, periods or hyphens, starting and ending with a
 * letter or number, with no two periods in a row, no hyphen next to a period, not in IP address format
 * and not ending in --x-s3 or -s3alias.
 *
 * <p>This is the rule of the console's own S3 create form, copied verbatim from the bucketName field in
 * packages/api/src/cloud-spi/storageSchema.ts. The two must match.
 */
export const AWS_CLOUDTRAIL_BUCKET_NAME_PATTERN = '^(?!\\d+\\.\\d+\\.\\d+\\.\\d+$)(?!.*\\.\\.)(?!.*\\.-)(?!.*-\\.)(?!.*--x-s3$)(?!.*-s3alias$)[a-z0-9][a-z0-9.\\-]{1,61}[a-z0-9]$'
export const AWS_CLOUDTRAIL_BUCKET_NAME_MESSAGE =
    'Use 3 to 63 lowercase letters, numbers, periods, or hyphens, starting and ending with a letter or number, with no two periods in a row, no hyphen next to a period, not an IP address, and not ending in --x-s3 or -s3alias.'

const awsCloudTrailColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 's3BucketName', label: 'S3 bucket', path: 'metadata.s3BucketName'},
    {name: 'eventSource', label: 'Event source', path: 'metadata.eventSource'},
    {name: 'username', label: 'User', path: 'metadata.username'},
    {name: 'createdAt', label: 'Event time', format: 'datetime'},
]

const awsCloudTrailFilters: FieldSchema[] = [
    {
        name: 'search',
        label: 'Search',
        type: 'text',
        required: false,
        description: 'Matches part of a trail\'s name, ARN or bucket, or of an event\'s name, source, user, id or resource names, in any case. Events are searched among the newest 200.',
    },
    {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        required: false,
        description: 'Leave unset to list trails and the event history together.',
        options: [
            {label: 'Trails', value: 'trails'},
            {label: 'Event history (newest 200)', value: 'events'},
        ],
    },
]

const awsCloudTrailActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List trails and recent events', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create trail', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect trail or event', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete trail', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * CloudTrail through Floci core, which serves the JSON 1.1 CloudTrail target.
 * The console lists the trails whose home Region is the one picked, with their
 * logging status, and the newest events of the event history. It creates a
 * trail from a name and a bucket and deletes a trail. Inspect reads a trail's
 * logging status and event selectors, and an event's full record. Starting and
 * stopping logging, selector and trail updates and tags are not offered.
 */
export function awsCloudTrailSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'cloudtrail',
        displayName: 'CloudTrail',
        fields: [
            {
                name: 'name',
                label: 'Trail name',
                type: 'text',
                required: true,
                description: AWS_CLOUDTRAIL_TRAIL_NAME_MESSAGE,
                validation: {
                    minLength: 3,
                    maxLength: 128,
                    pattern: AWS_CLOUDTRAIL_TRAIL_NAME_PATTERN,
                    message: AWS_CLOUDTRAIL_TRAIL_NAME_MESSAGE,
                },
            },
            {
                name: 's3BucketName',
                label: 'S3 bucket',
                type: 'text',
                required: true,
                description: 'The bucket the trail delivers its log files to. Floci does not check that it exists or that its policy lets CloudTrail write to it.',
                validation: {
                    minLength: 3,
                    maxLength: 63,
                    pattern: AWS_CLOUDTRAIL_BUCKET_NAME_PATTERN,
                    message: AWS_CLOUDTRAIL_BUCKET_NAME_MESSAGE,
                },
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: awsCloudTrailActions},
        filters: awsCloudTrailFilters,
        columns: awsCloudTrailColumns,
    }
}

import {
    CreateDeliveryStreamCommand,
    DeleteDeliveryStreamCommand,
    DescribeDeliveryStreamCommand,
    ListDeliveryStreamsCommand,
    PutRecordBatchCommand,
    type DeliveryStreamDescription,
    type DestinationDescription,
    type FirehoseClient,
} from '@aws-sdk/client-firehose'
import {firehose as defaultFirehose} from '../aws'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {awsFirehoseSchema} from '../cloud-spi/firehoseSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    PutStreamMessageInput,
    PutStreamMessagesResult,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {regionFromArn} from './arnRegion'

const STREAM_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
const ROLE_ARN_PATTERN = /^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/
const DESCRIBE_BATCH_SIZE = 10
const LIST_PAGE_SIZE = 100

/** AWS Data Firehose delivery streams as their own category beside Kinesis. */
export class AwsFirehoseAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'firehose' as const

    constructor(private readonly firehose: FirehoseClient = defaultFirehose) {}

    schema(): ServiceSchema {
        return awsFirehoseSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const names = filterBySearch(await this.listStreamNames(), query.search)
        const resources: CloudResource[] = []

        for (let index = 0; index < names.length; index += DESCRIBE_BATCH_SIZE) {
            const batch = names.slice(index, index + DESCRIBE_BATCH_SIZE)
            const described = await Promise.all(batch.map((name) => this.describe(name)))
            resources.push(...described.filter((resource): resource is CloudResource => resource !== null))
        }

        return resources
    }

    async get(id: string): Promise<CloudResource | null> {
        return this.describe(id)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = streamName(input.values.name)
        const bucketName = bucket(input.values.bucketName)
        const roleArn = role(input.values.roleArn)
        const prefix = stringValue(input.values.prefix)
        const sizeInMBs = optionalInteger(input.values.sizeInMBs, 'sizeInMBs', 1, 128)
        const intervalInSeconds = optionalInteger(input.values.intervalInSeconds, 'intervalInSeconds', 0, 900)

        await this.firehose.send(new CreateDeliveryStreamCommand({
            DeliveryStreamName: name,
            DeliveryStreamType: 'DirectPut',
            ExtendedS3DestinationConfiguration: {
                RoleARN: roleArn,
                BucketARN: `arn:aws:s3:::${bucketName}`,
                ...(prefix ? {Prefix: prefix} : {}),
                ...(sizeInMBs !== undefined || intervalInSeconds !== undefined
                    ? {BufferingHints: {SizeInMBs: sizeInMBs, IntervalInSeconds: intervalInSeconds}}
                    : {}),
            },
        }))
        return (await this.describe(name)) ?? pendingResource(name, bucketName)
    }

    async delete(id: string): Promise<void> {
        await this.firehose.send(new DeleteDeliveryStreamCommand({DeliveryStreamName: id}))
    }

    /** One record per entry; Firehose has no partition key, so `key` is not sent. */
    async putMessages(id: string, messages: PutStreamMessageInput[]): Promise<PutStreamMessagesResult> {
        const response = await this.firehose.send(new PutRecordBatchCommand({
            DeliveryStreamName: id,
            Records: messages.map((message) => ({Data: new TextEncoder().encode(message.value)})),
        }))
        const entries = (response.RequestResponses ?? []).map((entry) => ({
            ...(entry.ErrorCode ? {error: entry.ErrorCode} : {}),
            ...(entry.ErrorMessage ? {errorMessage: entry.ErrorMessage} : {}),
        }))
        return {failures: response.FailedPutCount ?? 0, entries}
    }

    /** Name listing avoids the per-stream describe fan-out used by the resource table. */
    async health(): Promise<void> {
        await this.firehose.send(new ListDeliveryStreamsCommand({Limit: 1}))
    }

    private async listStreamNames(): Promise<string[]> {
        const names: string[] = []
        let startName: string | undefined

        for (;;) {
            const response = await this.firehose.send(new ListDeliveryStreamsCommand({
                Limit: LIST_PAGE_SIZE,
                ExclusiveStartDeliveryStreamName: startName,
            }))
            const page = response.DeliveryStreamNames ?? []
            names.push(...page)
            if (!response.HasMoreDeliveryStreams) break
            const last = page.at(-1)
            if (!last || last === startName) {
                throw new RuntimeError('Data Firehose returned HasMoreDeliveryStreams without a usable continuation point')
            }
            startName = last
        }

        return [...new Set(names)]
    }

    private async describe(name: string): Promise<CloudResource | null> {
        try {
            const response = await this.firehose.send(new DescribeDeliveryStreamCommand({DeliveryStreamName: name}))
            if (!response.DeliveryStreamDescription) {
                throw new RuntimeError(`Data Firehose did not return a description for delivery stream ${name}`)
            }
            return streamResource(response.DeliveryStreamDescription)
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }
}

function streamResource(description: DeliveryStreamDescription): CloudResource {
    const name = description.DeliveryStreamName ?? ''
    const destination = destinationMetadata(description.Destinations?.[0])
    return {
        id: name,
        name,
        cloud: 'aws',
        service: 'firehose',
        type: 'firehose-delivery-stream',
        region: regionFromArn(description.DeliveryStreamARN),
        createdAt: description.CreateTimestamp?.toISOString() ?? null,
        status: description.DeliveryStreamStatus ?? null,
        metadata: {
            provider: 'aws',
            arn: description.DeliveryStreamARN,
            deliveryStreamType: description.DeliveryStreamType,
            versionId: description.VersionId,
            lastUpdatedAt: description.LastUpdateTimestamp?.toISOString(),
            encryptionStatus: description.DeliveryStreamEncryptionConfiguration?.Status,
            failure: description.FailureDescription?.Details,
            destinationCount: description.Destinations?.length ?? 0,
            ...destination,
        },
    }
}

/** The first destination only: the console creates one, and the others read the same way. */
function destinationMetadata(destination?: DestinationDescription): Record<string, unknown> {
    if (!destination) return {}
    const s3 = destination.ExtendedS3DestinationDescription ?? destination.S3DestinationDescription
    const bucketArn = s3?.BucketARN
    return {
        destinationId: destination.DestinationId,
        destinationType: destinationType(destination),
        bucketArn,
        bucketName: bucketArn?.split(':::')[1]?.split('/')[0],
        roleArn: s3?.RoleARN,
        prefix: s3?.Prefix,
        errorOutputPrefix: s3?.ErrorOutputPrefix,
        compressionFormat: s3?.CompressionFormat,
        bufferingSizeMegabytes: s3?.BufferingHints?.SizeInMBs,
        bufferingIntervalSeconds: s3?.BufferingHints?.IntervalInSeconds,
    }
}

function destinationType(destination: DestinationDescription): string {
    if (destination.ExtendedS3DestinationDescription || destination.S3DestinationDescription) return 'S3'
    if (destination.RedshiftDestinationDescription) return 'Redshift'
    if (destination.HttpEndpointDestinationDescription) return 'HTTP endpoint'
    if (destination.AmazonopensearchserviceDestinationDescription || destination.ElasticsearchDestinationDescription) return 'OpenSearch'
    if (destination.SplunkDestinationDescription) return 'Splunk'
    return 'Other'
}

function pendingResource(name: string, bucketName: string): CloudResource {
    return {
        id: name,
        name,
        cloud: 'aws',
        service: 'firehose',
        type: 'firehose-delivery-stream',
        region: null,
        createdAt: null,
        status: 'CREATING',
        metadata: {provider: 'aws', deliveryStreamType: 'DirectPut', destinationType: 'S3', bucketName},
    }
}

function streamName(value: unknown): string {
    const name = stringValue(value)
    if (!name) throw new ValidationError('name is required')
    if (!STREAM_NAME_PATTERN.test(name)) {
        throw new ValidationError('Use a valid delivery stream name: 1-64 letters, numbers, underscores, hyphens, or periods.')
    }
    return name
}

function bucket(value: unknown): string {
    const name = stringValue(value)
    if (!name) throw new ValidationError('bucketName is required')
    if (!BUCKET_NAME_PATTERN.test(name)) throw new ValidationError('bucketName must be a valid S3 bucket name')
    return name
}

function role(value: unknown): string {
    const arn = stringValue(value)
    if (!arn) throw new ValidationError('roleArn is required')
    if (!ROLE_ARN_PATTERN.test(arn)) {
        throw new ValidationError('roleArn must be an IAM role ARN, such as arn:aws:iam::000000000000:role/firehose-delivery')
    }
    return arn
}

function optionalInteger(value: unknown, field: string, min: number, max: number): number | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const parsed = typeof value === 'number' ? value : Number(stringValue(value))
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        throw new ValidationError(`${field} must be a whole number between ${min} and ${max}`)
    }
    return parsed
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function filterBySearch(names: string[], search?: string): string[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return names
    return names.filter((name) => name.toLowerCase().includes(normalized))
}

function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const candidate = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return candidate.name === 'ResourceNotFoundException' || candidate.$metadata?.httpStatusCode === 404
}

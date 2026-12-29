import {describe, expect, test} from 'bun:test'
import {
    CreateDeliveryStreamCommand,
    type CreateDeliveryStreamCommandInput,
    DeleteDeliveryStreamCommand,
    DescribeDeliveryStreamCommand,
    ListDeliveryStreamsCommand,
    PutRecordBatchCommand,
    type DeliveryStreamDescription,
    type FirehoseClient,
} from '@aws-sdk/client-firehose'
import {ValidationError} from '../cloud-spi/errors'
import {AwsFirehoseAdapter} from './AwsFirehoseAdapter'

type SendHandler = (command: unknown) => Promise<unknown>

const ROLE = 'arn:aws:iam::000000000000:role/firehose-delivery'

const ORDERS: DeliveryStreamDescription = {
    DeliveryStreamName: 'orders',
    DeliveryStreamARN: 'arn:aws:firehose:eu-west-1:000000000000:deliverystream/orders',
    DeliveryStreamStatus: 'ACTIVE',
    DeliveryStreamType: 'DirectPut',
    VersionId: '1',
    CreateTimestamp: new Date('2026-12-29T00:00:00.000Z'),
    DeliveryStreamEncryptionConfiguration: {KeyType: 'AWS_OWNED_CMK', Status: 'DISABLED'},
    HasMoreDestinations: false,
    Destinations: [{
        DestinationId: 'destinationId-000000000001',
        ExtendedS3DestinationDescription: {
            RoleARN: ROLE,
            BucketARN: 'arn:aws:s3:::fh-bucket',
            Prefix: 'in/',
            BufferingHints: {SizeInMBs: 1, IntervalInSeconds: 60},
            CompressionFormat: 'UNCOMPRESSED',
            EncryptionConfiguration: {NoEncryptionConfig: 'NoEncryption'},
        },
    }],
}

describe('AwsFirehoseAdapter', () => {
    test('identifies Data Firehose as the AWS firehose adapter', () => {
        const adapter = createAdapter()

        expect(adapter.cloud).toBe('aws')
        expect(adapter.service).toBe('firehose')
        expect(adapter.schema()).toMatchObject({cloud: 'aws', service: 'firehose', displayName: 'Data Firehose'})
        expect(adapter.schema().actions).toEqual(['list', 'create', 'inspect', 'delete'])
    })

    test('advertises put records only for what the adapter implements', () => {
        const adapter = createAdapter()
        const names = adapter.schema().capabilities?.resourceActions?.map((capability) => capability.name)

        expect(names).toContain('putMessages')
        expect(names).not.toContain('readMessages')
        expect(typeof adapter.putMessages).toBe('function')
        expect((adapter as {readMessages?: unknown}).readMessages).toBeUndefined()
    })

    test('lists an empty runtime without describing anything', async () => {
        const commands: unknown[] = []
        const adapter = createAdapter(async (command) => {
            commands.push(command)
            return {DeliveryStreamNames: [], HasMoreDeliveryStreams: false}
        })

        expect(await adapter.list()).toEqual([])
        expect(commands).toHaveLength(1)
    })

    test('pages through names by the last name seen and describes each stream', async () => {
        const starts: Array<string | undefined> = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListDeliveryStreamsCommand) {
                starts.push(command.input.ExclusiveStartDeliveryStreamName)
                return command.input.ExclusiveStartDeliveryStreamName
                    ? {DeliveryStreamNames: ['payments'], HasMoreDeliveryStreams: false}
                    : {DeliveryStreamNames: ['orders'], HasMoreDeliveryStreams: true}
            }
            if (command instanceof DescribeDeliveryStreamCommand) {
                return {DeliveryStreamDescription: {...ORDERS, DeliveryStreamName: command.input.DeliveryStreamName}}
            }
            throw new Error('unexpected command')
        })

        const resources = await adapter.list()

        expect(starts).toEqual([undefined, 'orders'])
        expect(resources.map((resource) => resource.name)).toEqual(['orders', 'payments'])
    })

    test('fails loudly when the runtime reports more pages without a continuation point', async () => {
        const adapter = createAdapter(async () => ({DeliveryStreamNames: [], HasMoreDeliveryStreams: true}))

        await expect(adapter.list()).rejects.toThrow('continuation point')
    })

    test('filters by search before describing', async () => {
        const described: string[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListDeliveryStreamsCommand) {
                return {DeliveryStreamNames: ['orders', 'payments'], HasMoreDeliveryStreams: false}
            }
            if (command instanceof DescribeDeliveryStreamCommand) {
                described.push(command.input.DeliveryStreamName as string)
                return {DeliveryStreamDescription: ORDERS}
            }
            throw new Error('unexpected command')
        })

        await adapter.list({search: 'PAY'})

        expect(described).toEqual(['payments'])
    })

    test('maps the S3 destination, buffering hints and status', async () => {
        const adapter = createAdapter(async () => ({DeliveryStreamDescription: ORDERS}))

        expect(await adapter.get('orders')).toMatchObject({
            id: 'orders',
            cloud: 'aws',
            service: 'firehose',
            region: 'eu-west-1',
            status: 'ACTIVE',
            createdAt: '2026-12-29T00:00:00.000Z',
            metadata: {
                deliveryStreamType: 'DirectPut',
                destinationType: 'S3',
                bucketName: 'fh-bucket',
                bucketArn: 'arn:aws:s3:::fh-bucket',
                roleArn: ROLE,
                prefix: 'in/',
                bufferingSizeMegabytes: 1,
                bufferingIntervalSeconds: 60,
                compressionFormat: 'UNCOMPRESSED',
                encryptionStatus: 'DISABLED',
            },
        })
    })

    test('names a destination other than S3 instead of showing an empty bucket', async () => {
        const adapter = createAdapter(async () => ({
            DeliveryStreamDescription: {
                ...ORDERS,
                Destinations: [{DestinationId: 'd-1', HttpEndpointDestinationDescription: {}}],
            },
        }))

        const resource = await adapter.get('orders')

        expect(resource?.metadata).toMatchObject({destinationType: 'HTTP endpoint'})
        expect(resource?.metadata?.bucketName).toBeUndefined()
    })

    test('returns null for a delivery stream that does not exist', async () => {
        const adapter = createAdapter(async () => {
            throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
        })

        expect(await adapter.get('missing')).toBeNull()
    })

    test('creates a direct put stream with an extended S3 destination', async () => {
        const created: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof CreateDeliveryStreamCommand) {
                created.push(command.input)
                return {DeliveryStreamARN: ORDERS.DeliveryStreamARN}
            }
            return {DeliveryStreamDescription: ORDERS}
        })

        const resource = await adapter.create({
            values: {name: 'orders', bucketName: 'fh-bucket', roleArn: ROLE, prefix: 'in/', sizeInMBs: '1', intervalInSeconds: '60'},
        })

        expect(created).toEqual([{
            DeliveryStreamName: 'orders',
            DeliveryStreamType: 'DirectPut',
            ExtendedS3DestinationConfiguration: {
                RoleARN: ROLE,
                BucketARN: 'arn:aws:s3:::fh-bucket',
                Prefix: 'in/',
                BufferingHints: {SizeInMBs: 1, IntervalInSeconds: 60},
            },
        }])
        expect(resource.status).toBe('ACTIVE')
    })

    test('omits buffering hints and prefix the user did not set', async () => {
        const created: CreateDeliveryStreamCommandInput[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof CreateDeliveryStreamCommand) {
                created.push(command.input)
                return {}
            }
            return {DeliveryStreamDescription: ORDERS}
        })

        await adapter.create({values: {name: 'orders', bucketName: 'fh-bucket', roleArn: ROLE}})

        expect(created[0].ExtendedS3DestinationConfiguration).toEqual({RoleARN: ROLE, BucketARN: 'arn:aws:s3:::fh-bucket'})
    })

    test.each([
        [{bucketName: 'fh-bucket', roleArn: ROLE}, 'name is required'],
        [{name: 'bad name', bucketName: 'fh-bucket', roleArn: ROLE}, 'valid delivery stream name'],
        [{name: 'orders', roleArn: ROLE}, 'bucketName is required'],
        [{name: 'orders', bucketName: 'Bad_Bucket', roleArn: ROLE}, 'valid S3 bucket name'],
        [{name: 'orders', bucketName: 'fh-bucket'}, 'roleArn is required'],
        [{name: 'orders', bucketName: 'fh-bucket', roleArn: 'role/x'}, 'IAM role ARN'],
        [{name: 'orders', bucketName: 'fh-bucket', roleArn: ROLE, sizeInMBs: '0'}, 'sizeInMBs'],
        [{name: 'orders', bucketName: 'fh-bucket', roleArn: ROLE, intervalInSeconds: '901'}, 'intervalInSeconds'],
    ])('rejects invalid create input %#', async (values, message) => {
        const adapter = createAdapter()

        const error = await adapter.create({values}).catch((caught) => caught)

        expect(error).toBeInstanceOf(ValidationError)
        expect(error.message).toContain(message)
    })

    test('deletes by delivery stream name', async () => {
        const deleted: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof DeleteDeliveryStreamCommand) deleted.push(command.input)
            return {}
        })

        await adapter.delete('orders')

        expect(deleted).toEqual([{DeliveryStreamName: 'orders'}])
    })

    test('puts records as UTF-8 data in one batch and reports per record failures', async () => {
        const sent: Array<{DeliveryStreamName?: string; Records?: Array<{Data?: Uint8Array}>}> = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof PutRecordBatchCommand) {
                sent.push(command.input)
                return {
                    FailedPutCount: 1,
                    RequestResponses: [{RecordId: 'a'}, {ErrorCode: 'ServiceUnavailableException', ErrorMessage: 'slow down'}],
                }
            }
            throw new Error('unexpected command')
        })

        const result = await adapter.putMessages('orders', [{value: 'héllo'}, {key: 'ignored', value: 'two'}])

        expect(sent[0].DeliveryStreamName).toBe('orders')
        expect(new TextDecoder().decode(sent[0].Records?.[0].Data)).toBe('héllo')
        expect(result).toEqual({
            failures: 1,
            entries: [{}, {error: 'ServiceUnavailableException', errorMessage: 'slow down'}],
        })
    })

    test('probes health with a one item list', async () => {
        const limits: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListDeliveryStreamsCommand) limits.push(command.input.Limit)
            return {DeliveryStreamNames: [], HasMoreDeliveryStreams: false}
        })

        await adapter.health()

        expect(limits).toEqual([1])
    })
})

function createAdapter(handler: SendHandler = async () => ({DeliveryStreamNames: [], HasMoreDeliveryStreams: false})): AwsFirehoseAdapter {
    return new AwsFirehoseAdapter({send: handler} as unknown as FirehoseClient)
}

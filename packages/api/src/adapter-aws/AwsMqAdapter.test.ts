import {describe, expect, test} from 'bun:test'
import {
    BadRequestException,
    ConflictException,
    CreateBrokerCommand,
    DeleteBrokerCommand,
    DeleteConfigurationCommand,
    DescribeBrokerCommand,
    DescribeConfigurationCommand,
    DescribeConfigurationRevisionCommand,
    ListBrokersCommand,
    ListConfigurationsCommand,
    MqServiceException,
    NotFoundException,
    type MqClient,
} from '@aws-sdk/client-mq'
import {AwsMqAdapter} from './AwsMqAdapter'
import {mapAwsSdkError} from './awsErrors'
import {RuntimeError, ValidationError, toHttpError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsMqAdapter({send} as unknown as MqClient)
}

const BROKER_ID = 'b-256abd73-ad43-4178-9db5-85c9096d9624'
const BROKER_ARN = `arn:aws:mq:us-east-1:000000000000:broker:probe-a:${BROKER_ID}`
const CONFIGURATION_ID = 'c-7a43e7a3-cf05-47cb-ac1b-9aa052b2cadc'
const CONFIGURATION_ARN = `arn:aws:mq:us-east-1:000000000000:configuration:${CONFIGURATION_ID}`

/** A broker as Floci lists it. */
const BROKER_SUMMARY = {
    BrokerArn: BROKER_ARN,
    BrokerId: BROKER_ID,
    BrokerName: 'probe-a',
    BrokerState: 'RUNNING',
    Created: new Date('2026-12-30T16:21:52Z'),
    DeploymentMode: 'SINGLE_INSTANCE',
    EngineType: 'RABBITMQ',
    HostInstanceType: 'mq.t3.micro',
}

/** The same broker as Floci describes it: the endpoints and the engine version are only here. */
const BROKER = {
    ...BROKER_SUMMARY,
    EngineVersion: '3.13',
    AutoMinorVersionUpgrade: true,
    PubliclyAccessible: false,
    BrokerInstances: [{ConsoleURL: 'http://localhost:15672', Endpoints: ['amqp://localhost:5672'], IpAddress: 'localhost'}],
    Logs: {General: false, GeneralLogGroup: `/aws/amazonmq/broker/${BROKER_ID}/general`},
}

/** Floci reports a RabbitMQ configuration's engine as `RabbitMQ`, not the `RABBITMQ` enum. */
const CONFIGURATION = {
    Arn: CONFIGURATION_ARN,
    AuthenticationStrategy: 'simple',
    Created: new Date('2026-12-30T16:22:42Z'),
    Description: 'Auto-generated default for probe-cfg on RabbitMQ 3.13',
    EngineType: 'RabbitMQ',
    EngineVersion: '3.13',
    Id: CONFIGURATION_ID,
    LatestRevision: {Created: new Date('2026-12-30T16:22:42Z'), Description: 'first', Revision: 1},
    Name: 'probe-cfg',
}

const VALID_VALUES = {brokerName: 'probe-a', username: 'admin', password: 'AdminPass12345'}

function conflict(message: string) {
    return new ConflictException({message, $metadata: {httpStatusCode: 409}})
}

function notFound(message: string) {
    return new NotFoundException({message, $metadata: {httpStatusCode: 404}})
}

describe('AwsMqAdapter list', () => {
    test('is empty when there are no brokers or configurations', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
    })

    test('lists brokers and configurations in one table, told apart by type', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [BROKER_SUMMARY]}
            if (command instanceof ListConfigurationsCommand) return {Configurations: [CONFIGURATION]}
            return {}
        })

        const resources = await adapter.list()

        expect(resources.map((resource) => [resource.type, resource.id, resource.name, resource.status])).toEqual([
            ['broker', BROKER_ARN, 'probe-a', 'RUNNING'],
            ['configuration', CONFIGURATION_ARN, 'probe-cfg', null],
        ])
        const [broker, configuration] = resources
        expect(broker.region).toBe('us-east-1')
        expect(broker.createdAt).toBe('2026-12-30T16:21:52.000Z')
        expect(broker.metadata).toMatchObject({brokerId: BROKER_ID, engineType: 'RABBITMQ', hostInstanceType: 'mq.t3.micro'})
        expect(configuration.metadata).toMatchObject({configurationId: CONFIGURATION_ID, engineType: 'RabbitMQ', engineVersion: '3.13', latestRevision: 1})
    })

    test('reads fields the runtime leaves out as unknown rather than inventing them', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [{BrokerArn: BROKER_ARN, BrokerId: BROKER_ID}]}
            if (command instanceof ListConfigurationsCommand) return {Configurations: [{Arn: CONFIGURATION_ARN, Id: CONFIGURATION_ID}]}
            return {}
        })

        const [broker, configuration] = await adapter.list()

        expect(broker.name).toBe(BROKER_ID)
        expect(broker.status).toBeNull()
        expect(broker.createdAt).toBeNull()
        expect(broker.metadata).toMatchObject({engineType: null, hostInstanceType: null})
        expect(configuration.name).toBe(CONFIGURATION_ID)
        expect(configuration.metadata).toMatchObject({engineType: null, latestRevision: null})
    })

    test('filters by search over id, name and state', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [BROKER_SUMMARY]}
            if (command instanceof ListConfigurationsCommand) return {Configurations: [CONFIGURATION]}
            return {}
        })

        expect((await adapter.list({search: 'PROBE-CFG'})).map((resource) => resource.type)).toEqual(['configuration'])
        expect((await adapter.list({search: 'running'})).map((resource) => resource.type)).toEqual(['broker'])
        expect(await adapter.list({search: 'nothing'})).toEqual([])
    })

    test('follows page tokens for both kinds', async () => {
        const brokerInputs: unknown[] = []
        const configurationInputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) {
                brokerInputs.push(command.input)
                return command.input.NextToken === undefined
                    ? {BrokerSummaries: [BROKER_SUMMARY], NextToken: 'next-broker'}
                    : {BrokerSummaries: [{...BROKER_SUMMARY, BrokerArn: `${BROKER_ARN}-2`, BrokerName: 'probe-b'}]}
            }
            if (command instanceof ListConfigurationsCommand) {
                configurationInputs.push(command.input)
                return command.input.NextToken === undefined
                    ? {Configurations: [CONFIGURATION], NextToken: 'next-config'}
                    : {Configurations: [{...CONFIGURATION, Arn: `${CONFIGURATION_ARN}-2`, Name: 'probe-cfg-2'}]}
            }
            return {}
        })

        const resources = await adapter.list()

        expect(resources.map((resource) => resource.name)).toEqual(['probe-a', 'probe-b', 'probe-cfg', 'probe-cfg-2'])
        expect(brokerInputs).toEqual([{NextToken: undefined}, {NextToken: 'next-broker'}])
        expect(configurationInputs).toEqual([{NextToken: undefined}, {NextToken: 'next-config'}])
    })

    test('lists the brokers when the runtime does not serve configurations', async () => {
        const unsupported = new MqServiceException({name: 'UnknownOperationException', $fault: 'client', message: 'Unknown operation: GET /v1/configurations', $metadata: {httpStatusCode: 400}})
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [BROKER_SUMMARY]}
            if (command instanceof ListConfigurationsCommand) throw unsupported
            return {}
        })

        expect((await adapter.list()).map((resource) => [resource.type, resource.name])).toEqual([['broker', 'probe-a']])
    })

    test('any other failure listing configurations still surfaces', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [BROKER_SUMMARY]}
            throw new Error('connection reset')
        })

        await expect(adapter.list()).rejects.toThrow('connection reset')
    })

    test('refuses a partial list when a runtime never stops paging', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBrokersCommand) return {BrokerSummaries: [], NextToken: 'same'}
            return {}
        })

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsMqAdapter get', () => {
    test('inspects a broker by ARN with endpoints, configuration and logs', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof DescribeBrokerCommand) {
                return {...BROKER, Configurations: {Current: {Id: CONFIGURATION_ID, Revision: 1}}}
            }
            return {}
        })

        const broker = await adapter.get(BROKER_ARN)

        expect(broker).toMatchObject({id: BROKER_ARN, name: 'probe-a', type: 'broker', status: 'RUNNING'})
        expect(broker?.metadata).toMatchObject({
            engineVersion: '3.13',
            publiclyAccessible: false,
            instances: [{consoleUrl: 'http://localhost:15672', endpoints: ['amqp://localhost:5672'], ipAddress: 'localhost'}],
            configuration: {id: CONFIGURATION_ID, revision: 1},
            logs: {general: false, generalLogGroup: `/aws/amazonmq/broker/${BROKER_ID}/general`},
        })
        expect((sent[0] as DescribeBrokerCommand).input).toEqual({BrokerId: BROKER_ID})
    })

    test('a broker with no configuration inspects with none', async () => {
        const adapter = createAdapter(async (command) => (command instanceof DescribeBrokerCommand ? BROKER : {}))

        expect((await adapter.get(BROKER_ID))?.metadata.configuration).toBeNull()
    })

    test('inspects a configuration with its latest revision decoded', async () => {
        const sent: unknown[] = []
        const data = 'consumer_timeout = 1800000\n'
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof DescribeConfigurationCommand) return {...CONFIGURATION, Tags: {team: 'a'}}
            if (command instanceof DescribeConfigurationRevisionCommand) return {Data: Buffer.from(data).toString('base64')}
            return {}
        })

        const configuration = await adapter.get(CONFIGURATION_ARN)

        expect(configuration).toMatchObject({id: CONFIGURATION_ARN, name: 'probe-cfg', type: 'configuration'})
        expect(configuration?.metadata).toMatchObject({data, tags: {team: 'a'}, latestRevision: 1})
        expect(sent.map((command) => (command as {input: unknown}).input)).toEqual([
            {ConfigurationId: CONFIGURATION_ID},
            {ConfigurationId: CONFIGURATION_ID, ConfigurationRevision: '1'},
        ])
    })

    test('a configuration without a revision inspects with no data and asks for none', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return command instanceof DescribeConfigurationCommand ? {...CONFIGURATION, LatestRevision: undefined} : {}
        })

        expect((await adapter.get(CONFIGURATION_ARN))?.metadata.data).toBeNull()
        expect(sent.some((command) => command instanceof DescribeConfigurationRevisionCommand)).toBe(false)
    })

    test('a missing broker or configuration is null, not an error', async () => {
        const adapter = createAdapter(async () => {
            throw notFound('Broker not found')
        })

        expect(await adapter.get(BROKER_ARN)).toBeNull()
        expect(await adapter.get(CONFIGURATION_ARN)).toBeNull()
    })

    test('any other failure surfaces', async () => {
        const adapter = createAdapter(async () => {
            throw new Error('connection reset')
        })

        await expect(adapter.get(BROKER_ARN)).rejects.toThrow('connection reset')
    })
})

describe('AwsMqAdapter create', () => {
    test('creates a single instance RabbitMQ broker and returns it described', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof CreateBrokerCommand) return {BrokerArn: BROKER_ARN, BrokerId: BROKER_ID}
            if (command instanceof DescribeBrokerCommand) return {...BROKER, BrokerState: 'CREATION_IN_PROGRESS'}
            return {}
        })

        const broker = await adapter.create({values: {...VALID_VALUES, engineVersion: '4.2', hostInstanceType: 'mq.m5.large'}})

        expect((sent[0] as CreateBrokerCommand).input).toEqual({
            BrokerName: 'probe-a',
            EngineType: 'RABBITMQ',
            EngineVersion: '4.2',
            DeploymentMode: 'SINGLE_INSTANCE',
            HostInstanceType: 'mq.m5.large',
            PubliclyAccessible: false,
            AutoMinorVersionUpgrade: true,
            Users: [{Username: 'admin', Password: 'AdminPass12345', ConsoleAccess: true}],
        })
        expect(broker).toMatchObject({id: BROKER_ARN, type: 'broker', status: 'CREATION_IN_PROGRESS'})
        expect(JSON.stringify(broker)).not.toContain('AdminPass12345')
    })

    test('defaults the version and instance type', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return command instanceof CreateBrokerCommand ? {BrokerArn: BROKER_ARN, BrokerId: BROKER_ID} : BROKER
        })

        await adapter.create({values: VALID_VALUES})

        expect((sent[0] as CreateBrokerCommand).input).toMatchObject({EngineVersion: '3.13', HostInstanceType: 'mq.t3.micro'})
    })

    test('falls back to the create answer when the broker cannot be described yet', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof CreateBrokerCommand) return {BrokerArn: BROKER_ARN, BrokerId: BROKER_ID}
            throw notFound('Broker not found')
        })

        expect(await adapter.create({values: VALID_VALUES})).toMatchObject({id: BROKER_ARN, name: 'probe-a', type: 'broker'})
    })

    test('refuses a result with no broker id', async () => {
        const adapter = createAdapter(async () => ({}))

        await expect(adapter.create({values: VALID_VALUES})).rejects.toBeInstanceOf(RuntimeError)
    })

    test('validates the input before calling the runtime', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        for (const values of [
            {...VALID_VALUES, brokerName: ''},
            {...VALID_VALUES, brokerName: 'has space'},
            {...VALID_VALUES, brokerName: 'x'.repeat(51)},
            {...VALID_VALUES, username: ' '},
            {...VALID_VALUES, password: 'short'},
            {...VALID_VALUES, password: 'x'.repeat(251)},
            {...VALID_VALUES, password: undefined},
            {...VALID_VALUES, engineVersion: '9.9'},
        ]) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(sent).toEqual([])
    })

    test('a duplicate name is a conflict', async () => {
        const failure = conflict('Broker already exists: probe-a')
        const adapter = createAdapter(async () => {
            throw failure
        })

        const caught = await adapter.create({values: VALID_VALUES}).catch((error: unknown) => error)

        expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 409, body: {code: 'resource_conflict', detail: failure.message}})
    })

    test('an engine the runtime does not emulate surfaces as an invalid request', async () => {
        const refusal = new BadRequestException({message: 'EngineType ACTIVEMQ is not supported; only RabbitMQ is emulated', $metadata: {httpStatusCode: 400}})
        const adapter = createAdapter(async () => {
            throw refusal
        })

        const caught = await adapter.create({values: VALID_VALUES}).catch((error: unknown) => error)

        expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 400, body: {message: refusal.message}})
    })
})

describe('AwsMqAdapter delete', () => {
    test('deletes a broker by the id read from its ARN', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete(BROKER_ARN)

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(DeleteBrokerCommand)
        expect((sent[0] as DeleteBrokerCommand).input).toEqual({BrokerId: BROKER_ID})
    })

    test('deletes a configuration by the id read from its ARN', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete(CONFIGURATION_ARN)

        expect(sent[0]).toBeInstanceOf(DeleteConfigurationCommand)
        expect((sent[0] as DeleteConfigurationCommand).input).toEqual({ConfigurationId: CONFIGURATION_ID})
    })

    test('a configuration a broker holds is refused with the runtime message', async () => {
        const refusal = conflict(`Configuration ID [${CONFIGURATION_ID}] is already in use. Remove the configuration from all brokers and retry the request.`)
        const adapter = createAdapter(async () => {
            throw refusal
        })

        const caught = await adapter.delete(CONFIGURATION_ARN).catch((error: unknown) => error)

        expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 409, body: {code: 'resource_conflict', detail: refusal.message}})
    })

    test('a missing broker is a not found', async () => {
        const adapter = createAdapter(async () => {
            throw notFound('Broker not found: b-nope')
        })

        const caught = await adapter.delete('b-nope').catch((error: unknown) => error)

        expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 404})
    })
})

describe('AwsMqAdapter health', () => {
    test('lists one page of brokers', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.health()

        expect((sent[0] as ListBrokersCommand).input).toEqual({MaxResults: 5})
    })
})

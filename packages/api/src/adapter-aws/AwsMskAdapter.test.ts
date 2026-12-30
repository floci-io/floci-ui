import {describe, expect, test} from 'bun:test'
import {
    CreateClusterV2Command,
    CreateConfigurationCommand,
    DeleteClusterCommand,
    DeleteConfigurationCommand,
    DescribeClusterV2Command,
    DescribeConfigurationCommand,
    GetBootstrapBrokersCommand,
    ListClustersV2Command,
    ListConfigurationRevisionsCommand,
    ListConfigurationsCommand,
    ListNodesCommand,
    ListScramSecretsCommand,
    type KafkaClient,
} from '@aws-sdk/client-kafka'
import {AwsMskAdapter} from './AwsMskAdapter'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsMskAdapter({send} as unknown as KafkaClient)
}

function sdkError(name: string, status: number, message = name): Error {
    return Object.assign(new Error(message), {name, $metadata: {httpStatusCode: status}})
}

const CLUSTER_ARN = 'arn:aws:kafka:us-east-1:000000000000:cluster/demo/abc-1'
const CONFIG_ARN = 'arn:aws:kafka:us-east-1:000000000000:configuration/base/def-2'

const CLUSTER = {
    ClusterArn: CLUSTER_ARN,
    ClusterName: 'demo',
    State: 'ACTIVE',
    ClusterType: 'PROVISIONED',
    CreationTime: new Date('2026-12-01T00:00:00Z'),
    CurrentVersion: 'K1',
    Provisioned: {NumberOfBrokerNodes: 2, CurrentBrokerSoftwareInfo: {KafkaVersion: '3.6.1'}},
}

const CONFIGURATION = {
    Arn: CONFIG_ARN,
    Name: 'base',
    Description: 'base config',
    KafkaVersions: ['3.6.1'],
    State: 'ACTIVE',
    CreationTime: new Date('2026-12-02T00:00:00Z'),
    LatestRevision: {Revision: 3, CreationTime: new Date('2026-12-02T00:00:00Z')},
}

describe('AwsMskAdapter list', () => {
    test('is empty when there are no clusters or configurations', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
    })

    test('lists clusters and configurations in one table, told apart by type', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListClustersV2Command) return {ClusterInfoList: [CLUSTER]}
            if (command instanceof ListConfigurationsCommand) return {Configurations: [CONFIGURATION]}
            return {}
        })

        const resources = await adapter.list()

        expect(resources.map((resource) => [resource.type, resource.name, resource.status])).toEqual([
            ['msk-cluster', 'demo', 'ACTIVE'],
            ['msk-configuration', 'base', 'ACTIVE'],
        ])
        const [cluster, configuration] = resources
        expect(cluster.id).toBe(CLUSTER_ARN)
        expect(cluster.metadata).toMatchObject({clusterType: 'PROVISIONED', kafkaVersion: '3.6.1', numberOfBrokerNodes: 2})
        expect(configuration.metadata).toMatchObject({latestRevision: 3, kafkaVersions: ['3.6.1']})
    })

    test('lists a serverless cluster with no version or broker count', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListClustersV2Command) {
                return {ClusterInfoList: [{ClusterArn: 'arn:aws:kafka:us-east-1:000000000000:cluster/sl/z-1', ClusterName: 'sl', State: 'ACTIVE', ClusterType: 'SERVERLESS'}]}
            }
            return {}
        })

        const [cluster] = await adapter.list()
        expect(cluster.metadata).toMatchObject({clusterType: 'SERVERLESS', kafkaVersion: null, numberOfBrokerNodes: null})
    })

    test('follows the token across cluster pages and searches name, id and state', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListClustersV2Command) {
                const token = (command as ListClustersV2Command).input.NextToken
                return token
                    ? {ClusterInfoList: [{...CLUSTER, ClusterArn: 'arn:aws:kafka:us-east-1:000000000000:cluster/second/x-2', ClusterName: 'second', State: 'CREATING'}]}
                    : {ClusterInfoList: [CLUSTER], NextToken: 'next'}
            }
            return {}
        })

        expect((await adapter.list()).map((resource) => resource.name)).toEqual(['demo', 'second'])
        expect((await adapter.list({search: 'SECOND'})).map((resource) => resource.name)).toEqual(['second'])
        expect((await adapter.list({search: 'creating'})).map((resource) => resource.name)).toEqual(['second'])
    })

    test('follows the token across configuration pages', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListConfigurationsCommand) {
                const token = (command as ListConfigurationsCommand).input.NextToken
                return token
                    ? {Configurations: [{...CONFIGURATION, Arn: 'arn:aws:kafka:us-east-1:000000000000:configuration/two/y-3', Name: 'two'}]}
                    : {Configurations: [CONFIGURATION], NextToken: 'more'}
            }
            return {}
        })

        expect((await adapter.list()).map((resource) => resource.name)).toEqual(['base', 'two'])
    })

    test('refuses a runtime that never stops paging', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListClustersV2Command) return {ClusterInfoList: [], NextToken: 'again'}
            return {}
        })

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsMskAdapter get cluster', () => {
    test('carries bootstrap brokers, broker nodes and SCRAM secrets, read by cluster ARN', async () => {
        const asked: unknown[] = []
        const adapter = createAdapter(async (command) => {
            asked.push(command)
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: CLUSTER}
            if (command instanceof GetBootstrapBrokersCommand) {
                return {BootstrapBrokerString: 'b-1:9092', BootstrapBrokerStringTls: 'b-1:9094'}
            }
            if (command instanceof ListNodesCommand) {
                return {NodeInfoList: [{NodeType: 'BROKER', InstanceType: 'kafka.m5.large', NodeARN: 'node-1', BrokerNodeInfo: {BrokerId: 1, ClientSubnet: 'subnet-1', ClientVpcIpAddress: '10.0.0.5', Endpoints: ['b-1.demo']}}]}
            }
            if (command instanceof ListScramSecretsCommand) return {SecretArnList: ['arn:aws:secretsmanager:us-east-1:000000000000:secret:AmazonMSK_user']}
            return {}
        })

        const resource = await adapter.get(CLUSTER_ARN)

        expect(resource?.metadata.bootstrapBrokers).toEqual({plaintext: 'b-1:9092', tls: 'b-1:9094', saslScram: null, saslIam: null})
        expect(resource?.metadata.brokerNodes).toEqual([
            {nodeType: 'BROKER', instanceType: 'kafka.m5.large', brokerId: 1, clientSubnet: 'subnet-1', clientVpcIpAddress: '10.0.0.5', endpoints: ['b-1.demo'], nodeArn: 'node-1'},
        ])
        expect(resource?.metadata.scramSecrets).toEqual(['arn:aws:secretsmanager:us-east-1:000000000000:secret:AmazonMSK_user'])
        // Every inspect read addresses the cluster by its ARN.
        for (const Command of [GetBootstrapBrokersCommand, ListNodesCommand, ListScramSecretsCommand]) {
            const call = asked.find((command) => command instanceof Command) as {input: {ClusterArn?: string}}
            expect(call.input.ClusterArn).toBe(CLUSTER_ARN)
        }
    })

    test('a still-creating cluster inspects without brokers, nodes or secrets, tolerating a 500', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: {...CLUSTER, State: 'CREATING'}}
            // Floci answers a null bootstrap string as a 500 while the broker image downloads.
            if (command instanceof GetBootstrapBrokersCommand) throw sdkError('InternalServerErrorException', 500)
            if (command instanceof ListNodesCommand) throw sdkError('InternalServerErrorException', 500)
            if (command instanceof ListScramSecretsCommand) throw sdkError('InternalServerErrorException', 500)
            return {}
        })

        const resource = await adapter.get(CLUSTER_ARN)

        expect(resource?.status).toBe('CREATING')
        expect(resource?.metadata.bootstrapBrokers).toBeNull()
        expect(resource?.metadata.brokerNodes).toEqual([])
        expect(resource?.metadata.scramSecrets).toEqual([])
    })

    test('an ACTIVE cluster propagates an error from the inspect reads', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: CLUSTER}
            if (command instanceof GetBootstrapBrokersCommand) return {BootstrapBrokerString: 'b-1:9092'}
            if (command instanceof ListNodesCommand) throw sdkError('BadRequestException', 400)
            if (command instanceof ListScramSecretsCommand) return {SecretArnList: []}
            return {}
        })

        await expect(adapter.get(CLUSTER_ARN)).rejects.toThrow()
    })

    test('a serverless cluster skips ListNodes and ListScramSecrets but reads bootstrap brokers', async () => {
        const asked: unknown[] = []
        const adapter = createAdapter(async (command) => {
            asked.push(command)
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: {...CLUSTER, ClusterType: 'SERVERLESS', Provisioned: undefined}}
            if (command instanceof GetBootstrapBrokersCommand) return {BootstrapBrokerStringSaslIam: 'b-sl:9098'}
            if (command instanceof ListNodesCommand) throw sdkError('BadRequestException', 400, 'serverless has no nodes')
            if (command instanceof ListScramSecretsCommand) throw sdkError('BadRequestException', 400, 'serverless has no scram')
            return {}
        })

        const resource = await adapter.get(CLUSTER_ARN)

        expect(resource?.metadata.brokerNodes).toEqual([])
        expect(resource?.metadata.scramSecrets).toEqual([])
        expect(resource?.metadata.bootstrapBrokers).toEqual({plaintext: null, tls: null, saslScram: null, saslIam: 'b-sl:9098'})
        expect(asked.some((command) => command instanceof ListNodesCommand)).toBe(false)
        expect(asked.some((command) => command instanceof ListScramSecretsCommand)).toBe(false)
    })

    test('follows the token across node and SCRAM pages, and refuses a later-page error', async () => {
        // Page 2 is returned only for the token page 1 handed out, so a change that
        // dropped NextToken from either command would fail this test.
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: CLUSTER}
            if (command instanceof GetBootstrapBrokersCommand) return {BootstrapBrokerString: 'b-1:9092'}
            if (command instanceof ListNodesCommand) {
                const token = (command as ListNodesCommand).input.NextToken
                return token === 'n2'
                    ? {NodeInfoList: [{NodeType: 'BROKER', BrokerNodeInfo: {BrokerId: 2}}]}
                    : {NodeInfoList: [{NodeType: 'BROKER', BrokerNodeInfo: {BrokerId: 1}}], NextToken: 'n2'}
            }
            if (command instanceof ListScramSecretsCommand) {
                const token = (command as ListScramSecretsCommand).input.NextToken
                return token === 's2' ? {SecretArnList: ['b']} : {SecretArnList: ['a'], NextToken: 's2'}
            }
            return {}
        })

        const resource = await adapter.get(CLUSTER_ARN)
        expect((resource?.metadata.brokerNodes as unknown[]).length).toBe(2)
        expect(resource?.metadata.scramSecrets).toEqual(['a', 'b'])

        // A later page erroring on an ACTIVE cluster is a partial list, which is refused.
        const laterError = createAdapter(async (command) => {
            if (command instanceof DescribeClusterV2Command) return {ClusterInfo: CLUSTER}
            if (command instanceof GetBootstrapBrokersCommand) return {BootstrapBrokerString: 'b-1:9092'}
            if (command instanceof ListScramSecretsCommand) return {SecretArnList: []}
            if (command instanceof ListNodesCommand) {
                const token = (command as ListNodesCommand).input.NextToken
                if (token) throw sdkError('InternalServerErrorException', 500)
                return {NodeInfoList: [{NodeType: 'BROKER', BrokerNodeInfo: {BrokerId: 1}}], NextToken: 'n2'}
            }
            return {}
        })
        await expect(laterError.get(CLUSTER_ARN)).rejects.toThrow()
    })

    test('is null for a missing cluster and does not hide other failures', async () => {
        const missing = createAdapter(async () => {
            throw sdkError('NotFoundException', 404, 'gone')
        })
        const denied = createAdapter(async () => {
            throw sdkError('ForbiddenException', 403, 'denied')
        })

        expect(await missing.get(CLUSTER_ARN)).toBeNull()
        await expect(denied.get(CLUSTER_ARN)).rejects.toThrow('denied')
    })
})

describe('AwsMskAdapter get configuration', () => {
    test('carries its revisions in the order the runtime returns them', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeConfigurationCommand) return CONFIGURATION
            if (command instanceof ListConfigurationRevisionsCommand) {
                const token = (command as ListConfigurationRevisionsCommand).input.NextToken
                return token
                    ? {Revisions: [{Revision: 1, CreationTime: new Date('2026-12-01T00:00:00Z')}]}
                    : {Revisions: [{Revision: 3, Description: 'tune', CreationTime: new Date('2026-12-02T00:00:00Z')}], NextToken: 'r2'}
            }
            return {}
        })

        const resource = await adapter.get(CONFIG_ARN)

        expect(resource?.type).toBe('msk-configuration')
        expect(resource?.metadata.revisions).toEqual([
            {revision: 3, description: 'tune', createdAt: '2026-12-02T00:00:00.000Z'},
            {revision: 1, description: null, createdAt: '2026-12-01T00:00:00.000Z'},
        ])
    })

    test('is null for a missing configuration, which Floci reports as a 400', async () => {
        const missing = createAdapter(async (command) => {
            if (command instanceof DescribeConfigurationCommand) {
                throw sdkError('BadRequestException', 400, `Configuration ARN does not exist: ${CONFIG_ARN}`)
            }
            return {}
        })
        const otherBadRequest = createAdapter(async (command) => {
            if (command instanceof DescribeConfigurationCommand) throw sdkError('BadRequestException', 400, 'something else')
            return {}
        })

        expect(await missing.get(CONFIG_ARN)).toBeNull()
        await expect(otherBadRequest.get(CONFIG_ARN)).rejects.toThrow('something else')
    })
})

describe('AwsMskAdapter create', () => {
    test('creates a provisioned cluster with the chosen version, brokers, instance type and subnets', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {ClusterArn: CLUSTER_ARN, ClusterName: 'demo', State: 'CREATING', ClusterType: 'PROVISIONED'}
        })

        const resource = await adapter.create({values: {
            resourceType: 'cluster',
            clusterName: ' demo ',
            kafkaVersion: '3.7.0',
            numberOfBrokerNodes: '3',
            instanceType: 'kafka.m5.xlarge',
            clientSubnets: 'subnet-1, subnet-2',
        }})

        const {input} = sent[0] as CreateClusterV2Command
        expect(input.ClusterName).toBe('demo')
        expect(input.Provisioned).toEqual({
            KafkaVersion: '3.7.0',
            NumberOfBrokerNodes: 3,
            BrokerNodeGroupInfo: {InstanceType: 'kafka.m5.xlarge', ClientSubnets: ['subnet-1', 'subnet-2']},
        })
        // The created row echoes the requested version rather than showing it blank.
        expect(resource).toMatchObject({id: CLUSTER_ARN, type: 'msk-cluster', status: 'CREATING'})
        expect(resource.metadata).toMatchObject({kafkaVersion: '3.7.0', numberOfBrokerNodes: 3})
    })

    test('defaults version, broker count and instance type and omits empty subnets', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {ClusterArn: CLUSTER_ARN}
        }).create({values: {resourceType: 'cluster', clusterName: 'demo'}})

        const {input} = sent[0] as CreateClusterV2Command
        expect(input.Provisioned).toEqual({
            KafkaVersion: '3.6.1',
            NumberOfBrokerNodes: 1,
            BrokerNodeGroupInfo: {InstanceType: 'kafka.m5.large', ClientSubnets: undefined},
        })
    })

    test('creates a configuration, encoding its server properties', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {Arn: CONFIG_ARN, Name: 'base', State: 'ACTIVE', LatestRevision: {Revision: 1, CreationTime: new Date('2026-12-02T00:00:00Z')}}
        })

        const resource = await adapter.create({values: {
            resourceType: 'configuration',
            configurationName: 'base',
            serverProperties: 'auto.create.topics.enable=false',
            kafkaVersions: '3.6.1, 3.7.0',
        }})

        const {input} = sent[0] as CreateConfigurationCommand
        expect(input.Name).toBe('base')
        expect(input.KafkaVersions).toEqual(['3.6.1', '3.7.0'])
        expect(new TextDecoder().decode(input.ServerProperties)).toBe('auto.create.topics.enable=false')
        expect(resource).toMatchObject({id: CONFIG_ARN, type: 'msk-configuration'})
    })

    test('rejects a missing name and an unknown resource type before any request', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await expect(adapter.create({values: {resourceType: 'cluster'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {resourceType: 'configuration'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {resourceType: 'topic', clusterName: 'x'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {resourceType: 'cluster', clusterName: 'x', numberOfBrokerNodes: '0'}})).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toHaveLength(0)
    })
})

describe('AwsMskAdapter delete and health', () => {
    test('deletes a cluster by ClusterArn and a configuration by Arn', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete(CLUSTER_ARN)
        await adapter.delete(CONFIG_ARN)

        expect(sent[0]).toBeInstanceOf(DeleteClusterCommand)
        expect((sent[0] as DeleteClusterCommand).input).toEqual({ClusterArn: CLUSTER_ARN})
        expect(sent[1]).toBeInstanceOf(DeleteConfigurationCommand)
        expect((sent[1] as DeleteConfigurationCommand).input).toEqual({Arn: CONFIG_ARN})
    })

    test('health lists one cluster', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {}
        }).health()

        expect(sent[0]).toBeInstanceOf(ListClustersV2Command)
        expect((sent[0] as ListClustersV2Command).input).toEqual({MaxResults: 1})
    })
})

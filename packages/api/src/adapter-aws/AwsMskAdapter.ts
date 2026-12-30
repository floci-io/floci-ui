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
    type Cluster,
    type Configuration,
    type ConfigurationRevision,
    type GetBootstrapBrokersResponse,
    type KafkaClient,
    type NodeInfo,
} from '@aws-sdk/client-kafka'
import {
    AWS_MSK_DEFAULT_INSTANCE_TYPE,
    AWS_MSK_DEFAULT_KAFKA_VERSION,
    AWS_MSK_DEFAULT_SERVER_PROPERTIES,
    AWS_MSK_RESOURCE_TYPES,
    awsMskSchema,
} from '../cloud-spi/mskSchema'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * Amazon MSK through Floci core, which emulates the kafka control plane by
 * orchestrating Redpanda containers. Verified against the floci/floci MSK
 * service:
 *
 *   ListClustersV2, DescribeClusterV2, CreateClusterV2, DeleteCluster
 *   GetBootstrapBrokers, ListNodes, ListScramSecrets
 *   ListConfigurations, DescribeConfiguration, CreateConfiguration,
 *   DeleteConfiguration, ListConfigurationRevisions
 *
 * Clusters and broker configurations are told apart by their ARN: a cluster's
 * is `...:cluster/...`, a configuration's `...:configuration/...`. The id a
 * resource carries is its ARN, which the control-plane calls take directly.
 * Inspecting a cluster adds its bootstrap brokers, broker nodes and associated
 * SCRAM secrets; inspecting a configuration adds its revisions. GetBootstrapBrokers
 * fails while Floci has no bootstrap string, which happens before a cluster is
 * ACTIVE: Floci 2.7.0 answers 500, and floci-io/floci#12800 makes it answer 400
 * for a CREATING or FAILED cluster. Either way the three reads are tolerated as
 * absent when they fail on a non-ACTIVE cluster and propagate off an ACTIVE one.
 * ListNodes and ListScramSecrets are skipped for a serverless cluster, which Floci
 * refuses them for; GetBootstrapBrokers works for a serverless cluster.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

export class AwsMskAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'managedkafka' as const

    constructor(private readonly kafka: KafkaClient) {}

    schema(): ServiceSchema {
        return awsMskSchema()
    }

    descriptorOverride(): {displayName: string} {
        return {displayName: 'MSK'}
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const [clusters, configurations] = await Promise.all([this.listClusters(), this.listConfigurations()])
        const resources = [
            ...clusters.map((cluster) => clusterResource(cluster)),
            ...configurations.map((configuration) => configurationResource(configuration)),
        ]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        return isConfigurationArn(id) ? this.getConfiguration(id) : this.getCluster(id)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const resourceType = oneOf(input.values.resourceType, AWS_MSK_RESOURCE_TYPES, 'resourceType')
        return resourceType === 'cluster' ? this.createCluster(input) : this.createConfiguration(input)
    }

    async delete(id: string): Promise<void> {
        if (isConfigurationArn(id)) {
            await this.kafka.send(new DeleteConfigurationCommand({Arn: id}))
            return
        }
        await this.kafka.send(new DeleteClusterCommand({ClusterArn: id}))
    }

    async health(): Promise<void> {
        await this.kafka.send(new ListClustersV2Command({MaxResults: 1}))
    }

    private async createCluster(input: CreateResourceInput): Promise<CloudResource> {
        const clusterName = requiredString(input.values.clusterName, 'clusterName')
        const kafkaVersion = optionalString(input.values.kafkaVersion) ?? AWS_MSK_DEFAULT_KAFKA_VERSION
        const numberOfBrokerNodes = positiveInteger(input.values.numberOfBrokerNodes, 'numberOfBrokerNodes') ?? 1
        const instanceType = optionalString(input.values.instanceType) ?? AWS_MSK_DEFAULT_INSTANCE_TYPE
        const clientSubnets = csvList(input.values.clientSubnets)

        const created = await this.kafka.send(new CreateClusterV2Command({
            ClusterName: clusterName,
            Provisioned: {
                KafkaVersion: kafkaVersion,
                NumberOfBrokerNodes: numberOfBrokerNodes,
                // Omit empty subnets so the runtime defaults them, as with an empty KafkaVersions.
                BrokerNodeGroupInfo: {InstanceType: instanceType, ClientSubnets: clientSubnets.length > 0 ? clientSubnets : undefined},
            },
        }))
        if (!created.ClusterArn) throw new RuntimeError('MSK did not return the created cluster')
        return clusterResource({
            ClusterArn: created.ClusterArn,
            ClusterName: created.ClusterName ?? clusterName,
            State: created.State,
            ClusterType: created.ClusterType,
            // Echo the version the request named, so the created row is not blank.
            Provisioned: {
                NumberOfBrokerNodes: numberOfBrokerNodes,
                CurrentBrokerSoftwareInfo: {KafkaVersion: kafkaVersion},
            } as Cluster['Provisioned'],
        })
    }

    private async createConfiguration(input: CreateResourceInput): Promise<CloudResource> {
        const name = requiredString(input.values.configurationName, 'configurationName')
        const serverProperties = optionalString(input.values.serverProperties) ?? AWS_MSK_DEFAULT_SERVER_PROPERTIES
        const kafkaVersions = csvList(input.values.kafkaVersions)

        const created = await this.kafka.send(new CreateConfigurationCommand({
            Name: name,
            ServerProperties: new TextEncoder().encode(serverProperties),
            KafkaVersions: kafkaVersions.length > 0 ? kafkaVersions : undefined,
        }))
        if (!created.Arn) throw new RuntimeError('MSK did not return the created configuration')
        return configurationResource({
            Arn: created.Arn,
            Name: created.Name ?? name,
            Description: undefined,
            KafkaVersions: kafkaVersions,
            LatestRevision: created.LatestRevision,
            State: created.State,
            CreationTime: created.CreationTime,
        })
    }

    private async getCluster(arn: string): Promise<CloudResource | null> {
        let described
        try {
            described = await this.kafka.send(new DescribeClusterV2Command({ClusterArn: arn}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const cluster = described.ClusterInfo
        if (!cluster) return null

        // GetBootstrapBrokers fails while Floci has no bootstrap string, which
        // happens before a cluster is ACTIVE (500 on Floci 2.7.0, 400 after
        // floci-io/floci#12800), so a first-page failure of the three reads is
        // tolerated for a non-ACTIVE cluster; an ACTIVE one propagates. ListNodes
        // and ListScramSecrets do not apply to a serverless cluster, so they are
        // skipped rather than failed.
        const pending = cluster.State !== 'ACTIVE'
        const serverless = cluster.ClusterType === 'SERVERLESS'
        const [brokers, nodes, scramSecrets] = await Promise.all([
            this.bootstrapBrokers(arn, pending),
            serverless ? Promise.resolve<NodeInfo[]>([]) : this.listNodes(arn, pending),
            serverless ? Promise.resolve<string[]>([]) : this.listScramSecrets(arn, pending),
        ])
        const resource = clusterResource(cluster)
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                bootstrapBrokers: brokers ? bootstrapBrokersView(brokers) : null,
                brokerNodes: nodes.map(brokerNodeView),
                scramSecrets,
            },
        }
    }

    private async getConfiguration(arn: string): Promise<CloudResource | null> {
        let described
        try {
            described = await this.kafka.send(new DescribeConfigurationCommand({Arn: arn}))
        } catch (error) {
            if (isConfigurationMissing(error)) return null
            throw error
        }
        const revisions = await this.listConfigurationRevisions(arn)
        const resource = configurationResource({
            Arn: described.Arn,
            Name: described.Name,
            Description: described.Description,
            KafkaVersions: described.KafkaVersions,
            LatestRevision: described.LatestRevision,
            State: described.State,
            CreationTime: described.CreationTime,
        })
        return {
            ...resource,
            metadata: {...resource.metadata, revisions: revisions.map(revisionView)},
        }
    }

    private async listClusters(): Promise<Cluster[]> {
        const clusters: Cluster[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.kafka.send(new ListClustersV2Command({NextToken: nextToken}))
            clusters.push(...(response.ClusterInfoList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return clusters
        }
        throw new RuntimeError(`MSK kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listConfigurations(): Promise<Configuration[]> {
        const configurations: Configuration[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.kafka.send(new ListConfigurationsCommand({NextToken: nextToken}))
            configurations.push(...(response.Configurations ?? []))
            nextToken = response.NextToken
            if (!nextToken) return configurations
        }
        throw new RuntimeError(`MSK kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listNodes(clusterArn: string, tolerateFirstPage: boolean): Promise<NodeInfo[]> {
        const nodes: NodeInfo[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            let response
            try {
                response = await this.kafka.send(new ListNodesCommand({ClusterArn: clusterArn, NextToken: nextToken}))
            } catch (error) {
                // Only a first-page failure of a not-yet-active cluster is tolerated;
                // a later page erroring would be a partial list, which we refuse.
                if (page === 0 && tolerateFirstPage) return nodes
                throw error
            }
            nodes.push(...(response.NodeInfoList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return nodes
        }
        throw new RuntimeError(`MSK kept returning node pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listScramSecrets(clusterArn: string, tolerateFirstPage: boolean): Promise<string[]> {
        const secrets: string[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            let response
            try {
                response = await this.kafka.send(new ListScramSecretsCommand({ClusterArn: clusterArn, NextToken: nextToken}))
            } catch (error) {
                if (page === 0 && tolerateFirstPage) return secrets
                throw error
            }
            secrets.push(...(response.SecretArnList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return secrets
        }
        throw new RuntimeError(`MSK kept returning SCRAM pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listConfigurationRevisions(arn: string): Promise<ConfigurationRevision[]> {
        const revisions: ConfigurationRevision[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.kafka.send(new ListConfigurationRevisionsCommand({Arn: arn, NextToken: nextToken}))
            revisions.push(...(response.Revisions ?? []))
            nextToken = response.NextToken
            if (!nextToken) return revisions
        }
        throw new RuntimeError(`MSK kept returning revision pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async bootstrapBrokers(clusterArn: string, tolerate: boolean): Promise<GetBootstrapBrokersResponse | null> {
        try {
            return await this.kafka.send(new GetBootstrapBrokersCommand({ClusterArn: clusterArn}))
        } catch (error) {
            // A cluster that is not yet active has no brokers to report, and Floci
            // answers that read with an error (500 on 2.7.0, 400 after
            // floci-io/floci#12800), so any failure is tolerated then.
            if (tolerate) return null
            throw error
        }
    }
}

function clusterResource(cluster: Cluster): CloudResource {
    const arn = cluster.ClusterArn ?? ''
    const provisioned = cluster.Provisioned
    return {
        id: arn,
        name: cluster.ClusterName || arnLeaf(arn) || arn,
        cloud: 'aws',
        service: 'managedkafka',
        type: 'msk-cluster',
        region: arnRegion(arn),
        createdAt: cluster.CreationTime?.toISOString() ?? null,
        status: cluster.State ?? null,
        metadata: {
            provider: 'aws',
            arn,
            clusterType: cluster.ClusterType ?? null,
            kafkaVersion: provisioned?.CurrentBrokerSoftwareInfo?.KafkaVersion ?? null,
            numberOfBrokerNodes: provisioned?.NumberOfBrokerNodes ?? null,
            currentVersion: cluster.CurrentVersion ?? null,
            stateReason: cluster.StateInfo?.Message ?? null,
            tags: cluster.Tags ?? {},
        },
    }
}

function configurationResource(configuration: Configuration): CloudResource {
    const arn = configuration.Arn ?? ''
    return {
        id: arn,
        name: configuration.Name || arnLeaf(arn) || arn,
        cloud: 'aws',
        service: 'managedkafka',
        type: 'msk-configuration',
        region: arnRegion(arn),
        createdAt: configuration.CreationTime?.toISOString() ?? null,
        status: configuration.State ?? null,
        metadata: {
            provider: 'aws',
            arn,
            description: configuration.Description ?? null,
            kafkaVersions: configuration.KafkaVersions ?? [],
            latestRevision: configuration.LatestRevision?.Revision ?? null,
        },
    }
}

function bootstrapBrokersView(brokers: GetBootstrapBrokersResponse) {
    return {
        plaintext: brokers.BootstrapBrokerString ?? null,
        tls: brokers.BootstrapBrokerStringTls ?? null,
        saslScram: brokers.BootstrapBrokerStringSaslScram ?? null,
        saslIam: brokers.BootstrapBrokerStringSaslIam ?? null,
    }
}

function brokerNodeView(node: NodeInfo) {
    const broker = node.BrokerNodeInfo
    return {
        nodeType: node.NodeType ?? null,
        instanceType: node.InstanceType ?? null,
        brokerId: broker?.BrokerId ?? null,
        clientSubnet: broker?.ClientSubnet ?? null,
        clientVpcIpAddress: broker?.ClientVpcIpAddress ?? null,
        endpoints: broker?.Endpoints ?? [],
        nodeArn: node.NodeARN ?? null,
    }
}

function revisionView(revision: ConfigurationRevision) {
    return {
        revision: revision.Revision ?? null,
        description: revision.Description ?? null,
        createdAt: revision.CreationTime?.toISOString() ?? null,
    }
}

/** MSK configuration ARNs name `configuration/...`, cluster ARNs `cluster/...`. */
function isConfigurationArn(id: string): boolean {
    return id.includes(':configuration/')
}

function arnRegion(arn: string): string | null {
    return arn.split(':')[3] || null
}

function arnLeaf(arn: string): string {
    // arn:aws:kafka:region:account:cluster/<name>/<uuid> -> <name>
    const resource = arn.split(':')[5] ?? ''
    return resource.split('/')[1] ?? ''
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.status]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    throw new ValidationError(`${field} must be one of ${allowed.join(', ')}`)
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
}

/** Undefined when the field was left blank, so the caller's default applies. */
function positiveInteger(value: unknown, field: string): number | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const parsed = typeof value === 'number' ? value : Number(String(value).trim())
    if (!Number.isInteger(parsed) || parsed < 1) throw new ValidationError(`${field} must be a positive whole number`)
    return parsed
}

function csvList(value: unknown): string[] {
    if (typeof value !== 'string') return []
    return value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0)
}

function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'NotFoundException' || value.$metadata?.httpStatusCode === 404
}

/**
 * MSK answers DescribeConfiguration for an unknown ARN with a BadRequestException
 * (400) `Configuration ARN does not exist: <arn>`, as real MSK does, rather than
 * a NotFound. Treat that, and a plain not-found, as a missing configuration so
 * the console answers 404 instead of 400.
 */
function isConfigurationMissing(error: unknown): boolean {
    if (isNotFound(error)) return true
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; message?: string}
    return value.name === 'BadRequestException' && (value.message ?? '').startsWith('Configuration ARN does not exist')
}

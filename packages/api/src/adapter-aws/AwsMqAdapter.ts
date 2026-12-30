import {
    CreateBrokerCommand,
    DeleteBrokerCommand,
    DeleteConfigurationCommand,
    DescribeBrokerCommand,
    DescribeConfigurationCommand,
    DescribeConfigurationRevisionCommand,
    ListBrokersCommand,
    ListConfigurationsCommand,
    type BrokerSummary,
    type Configuration,
    type MqClient,
} from '@aws-sdk/client-mq'
import {regionFromArn} from './arnRegion'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AWS_MQ_BROKER_NAME_MESSAGE,
    AWS_MQ_BROKER_NAME_PATTERN,
    AWS_MQ_DEFAULT_HOST_INSTANCE_TYPE,
    AWS_MQ_ENGINE_VERSIONS,
    AWS_MQ_PASSWORD_MAX_LENGTH,
    AWS_MQ_PASSWORD_MESSAGE,
    AWS_MQ_PASSWORD_MIN_LENGTH,
    awsMqSchema,
} from '../cloud-spi/mqSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * Amazon MQ through Floci core, which serves the mq REST-JSON API. Every call
 * here is one the floci/floci Amazon MQ service documents:
 *
 *   ListBrokers, DescribeBroker, CreateBroker, DeleteBroker
 *   ListConfigurations, DescribeConfiguration, DescribeConfigurationRevision, DeleteConfiguration
 *
 * Brokers and configurations are told apart by their ARN: a broker's ends
 * `broker:<name>:<id>`, a configuration's `configuration:<id>`. The id a
 * resource carries is its ARN; the calls take the broker or configuration id
 * read from it. Floci emulates RabbitMQ in the SINGLE_INSTANCE deployment mode
 * only, which is what a created broker uses.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

const BROKER_ID = /:broker:[^:]+:([^:]+)$/
const CONFIGURATION_ID = /:configuration:([^:]+)$/

export class AwsMqAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'messagebroker' as const

    constructor(private readonly mq: MqClient) {}

    schema(): ServiceSchema {
        return awsMqSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const [brokers, configurations] = await Promise.all([this.listBrokers(), this.listConfigurationsIfServed()])
        const resources = [...brokers.map(brokerResource), ...configurations.map(configurationResource)]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const configurationId = configurationIdOf(id)
        return configurationId ? this.getConfiguration(configurationId) : this.getBroker(brokerIdOf(id))
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const brokerName = brokerNameOf(input.values.brokerName)
        const engineVersion = engineVersionOf(input.values.engineVersion)
        const hostInstanceType = optionalString(input.values.hostInstanceType) ?? AWS_MQ_DEFAULT_HOST_INSTANCE_TYPE
        const created = await this.mq.send(new CreateBrokerCommand({
            BrokerName: brokerName,
            EngineType: 'RABBITMQ',
            EngineVersion: engineVersion,
            DeploymentMode: 'SINGLE_INSTANCE',
            HostInstanceType: hostInstanceType,
            PubliclyAccessible: false,
            AutoMinorVersionUpgrade: true,
            Users: [{
                Username: requiredString(input.values.username, 'username'),
                Password: passwordOf(input.values.password),
                ConsoleAccess: true,
            }],
        }))
        if (!created.BrokerId) throw new RuntimeError('Amazon MQ did not return the created broker')
        const broker = await this.getBroker(created.BrokerId)
        return broker ?? brokerResource({
            BrokerArn: created.BrokerArn,
            BrokerId: created.BrokerId,
            BrokerName: brokerName,
            EngineType: 'RABBITMQ',
            DeploymentMode: 'SINGLE_INSTANCE',
            HostInstanceType: hostInstanceType,
        })
    }

    async delete(id: string): Promise<void> {
        const configurationId = configurationIdOf(id)
        if (configurationId) {
            await this.mq.send(new DeleteConfigurationCommand({ConfigurationId: configurationId}))
            return
        }
        await this.mq.send(new DeleteBrokerCommand({BrokerId: brokerIdOf(id)}))
    }

    async health(): Promise<void> {
        await this.mq.send(new ListBrokersCommand({MaxResults: 5}))
    }

    private async getBroker(brokerId: string): Promise<CloudResource | null> {
        let broker
        try {
            broker = await this.mq.send(new DescribeBrokerCommand({BrokerId: brokerId}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const resource = brokerResource(broker)
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                autoMinorVersionUpgrade: broker.AutoMinorVersionUpgrade ?? null,
                publiclyAccessible: broker.PubliclyAccessible ?? null,
                authenticationStrategy: broker.AuthenticationStrategy ?? null,
                storageType: broker.StorageType ?? null,
                securityGroups: broker.SecurityGroups ?? [],
                subnetIds: broker.SubnetIds ?? [],
                instances: (broker.BrokerInstances ?? []).map((instance) => ({
                    consoleUrl: instance.ConsoleURL ?? null,
                    endpoints: instance.Endpoints ?? [],
                    ipAddress: instance.IpAddress ?? null,
                })),
                configuration: broker.Configurations?.Current
                    ? {id: broker.Configurations.Current.Id ?? null, revision: broker.Configurations.Current.Revision ?? null}
                    : null,
                logs: broker.Logs
                    ? {general: broker.Logs.General ?? null, generalLogGroup: broker.Logs.GeneralLogGroup ?? null}
                    : null,
                maintenanceWindowStartTime: broker.MaintenanceWindowStartTime
                    ? {
                        dayOfWeek: broker.MaintenanceWindowStartTime.DayOfWeek ?? null,
                        timeOfDay: broker.MaintenanceWindowStartTime.TimeOfDay ?? null,
                        timeZone: broker.MaintenanceWindowStartTime.TimeZone ?? null,
                    }
                    : null,
                tags: broker.Tags ?? {},
            },
        }
    }

    private async getConfiguration(configurationId: string): Promise<CloudResource | null> {
        let configuration
        try {
            configuration = await this.mq.send(new DescribeConfigurationCommand({ConfigurationId: configurationId}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const resource = configurationResource({
            Arn: configuration.Arn,
            AuthenticationStrategy: configuration.AuthenticationStrategy,
            Created: configuration.Created,
            Description: configuration.Description,
            EngineType: configuration.EngineType,
            EngineVersion: configuration.EngineVersion,
            Id: configuration.Id ?? configurationId,
            LatestRevision: configuration.LatestRevision,
            Name: configuration.Name,
            Tags: configuration.Tags,
        })
        const revision = configuration.LatestRevision?.Revision
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                tags: configuration.Tags ?? {},
                data: revision === undefined ? null : await this.revisionData(configurationId, revision),
            },
        }
    }

    /** The revision's data is base64 on the wire; show the text the broker reads. */
    private async revisionData(configurationId: string, revision: number): Promise<string | null> {
        try {
            const response = await this.mq.send(new DescribeConfigurationRevisionCommand({
                ConfigurationId: configurationId,
                ConfigurationRevision: String(revision),
            }))
            return response.Data ? Buffer.from(response.Data, 'base64').toString('utf8') : null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }

    private async listBrokers(): Promise<BrokerSummary[]> {
        const brokers: BrokerSummary[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.mq.send(new ListBrokersCommand({NextToken: nextToken}))
            brokers.push(...(response.BrokerSummaries ?? []))
            nextToken = response.NextToken
            if (!nextToken) return brokers
        }
        throw new RuntimeError(`Amazon MQ kept returning broker pages after ${MAX_PAGES}; refusing a partial list`)
    }

    /**
     * Older Floci builds reject ListConfigurations signed for mq, because the MSK route claims the
     * path. Brokers are still worth listing then, so only that refusal is read as no configurations;
     * any other failure surfaces.
     */
    private async listConfigurationsIfServed(): Promise<Configuration[]> {
        try {
            return await this.listConfigurations()
        } catch (error) {
            if (isUnsupportedOperation(error)) return []
            throw error
        }
    }

    private async listConfigurations(): Promise<Configuration[]> {
        const configurations: Configuration[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.mq.send(new ListConfigurationsCommand({NextToken: nextToken}))
            configurations.push(...(response.Configurations ?? []))
            nextToken = response.NextToken
            if (!nextToken) return configurations
        }
        throw new RuntimeError(`Amazon MQ kept returning configuration pages after ${MAX_PAGES}; refusing a partial list`)
    }
}

/** What a list entry and a describe answer share, plus the engine version only a describe carries. */
type BrokerView = Partial<BrokerSummary> & {EngineVersion?: string}

function brokerResource(broker: BrokerView): CloudResource {
    const arn = broker.BrokerArn ?? ''
    const id = broker.BrokerId ?? brokerIdOf(arn)
    return {
        id: arn || id,
        name: broker.BrokerName || id,
        cloud: 'aws',
        service: 'messagebroker',
        type: 'broker',
        region: regionFromArn(arn),
        createdAt: broker.Created?.toISOString() ?? null,
        status: broker.BrokerState ?? null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            brokerId: id || null,
            engineType: broker.EngineType ?? null,
            engineVersion: broker.EngineVersion ?? null,
            deploymentMode: broker.DeploymentMode ?? null,
            hostInstanceType: broker.HostInstanceType ?? null,
        },
    }
}

function configurationResource(configuration: Configuration): CloudResource {
    const arn = configuration.Arn ?? ''
    const id = configuration.Id ?? ''
    return {
        id: arn || `configuration:${id}`,
        name: configuration.Name || id,
        cloud: 'aws',
        service: 'messagebroker',
        type: 'configuration',
        region: regionFromArn(arn),
        createdAt: configuration.Created?.toISOString() ?? null,
        status: null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            configurationId: id || null,
            engineType: configuration.EngineType ?? null,
            engineVersion: configuration.EngineVersion ?? null,
            authenticationStrategy: configuration.AuthenticationStrategy ?? null,
            description: configuration.Description ?? null,
            latestRevision: configuration.LatestRevision?.Revision ?? null,
            latestRevisionCreatedAt: configuration.LatestRevision?.Created?.toISOString() ?? null,
            latestRevisionDescription: configuration.LatestRevision?.Description ?? null,
        },
    }
}

function configurationIdOf(id: string): string | null {
    return CONFIGURATION_ID.exec(id)?.[1] ?? null
}

/** The broker id an ARN ends with, or the id itself when it is already one. */
function brokerIdOf(id: string): string {
    return BROKER_ID.exec(id)?.[1] ?? id
}

function brokerNameOf(value: unknown): string {
    const name = requiredString(value, 'brokerName')
    if (!new RegExp(AWS_MQ_BROKER_NAME_PATTERN).test(name)) throw new ValidationError(AWS_MQ_BROKER_NAME_MESSAGE)
    return name
}

function engineVersionOf(value: unknown): string {
    const version = optionalString(value) ?? AWS_MQ_ENGINE_VERSIONS[0]
    if (!AWS_MQ_ENGINE_VERSIONS.includes(version)) {
        throw new ValidationError(`engineVersion must be one of ${AWS_MQ_ENGINE_VERSIONS.join(', ')}`)
    }
    return version
}

function passwordOf(value: unknown): string {
    if (typeof value !== 'string' || value.length < AWS_MQ_PASSWORD_MIN_LENGTH || value.length > AWS_MQ_PASSWORD_MAX_LENGTH) {
        throw new ValidationError(AWS_MQ_PASSWORD_MESSAGE)
    }
    return value
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.status]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** Amazon MQ answers a missing broker or configuration with NotFoundException. */
function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'NotFoundException' || value.$metadata?.httpStatusCode === 404
}

/** A runtime that does not serve the operation: the Floci router answers UnknownOperationException. */
function isUnsupportedOperation(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'UnknownOperationException' || value.$metadata?.httpStatusCode === 501
}

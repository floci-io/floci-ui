import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

export const AWS_MSK_RESOURCE_TYPES = ['cluster', 'configuration'] as const

/**
 * AWS MSK cluster names: the AWS::MSK::Cluster reference documents only a length
 * of 1 to 64 (ClusterName: Minimum 1, Maximum 64) and no character pattern, so
 * the form checks the length alone and leaves any character rule to the runtime.
 */
export const AWS_MSK_CLUSTER_NAME_MESSAGE = 'Use 1 to 64 characters.'

/**
 * Configuration names: Floci accepts letters, numbers or hyphens, starting with
 * a letter or number, with no length cap, so the form does not impose one.
 */
export const AWS_MSK_CONFIGURATION_NAME_PATTERN = '^[0-9A-Za-z][0-9A-Za-z\\-]*$'
export const AWS_MSK_CONFIGURATION_NAME_MESSAGE =
    'Use letters, numbers, or hyphens, starting with a letter or number.'

/**
 * Common MSK broker instance types, offered for convenience. Floci does not
 * validate the type, so the list is not exhaustive.
 */
export const AWS_MSK_INSTANCE_TYPES = [
    'kafka.t3.small',
    'kafka.m5.large',
    'kafka.m5.xlarge',
    'kafka.m5.2xlarge',
    'kafka.m5.4xlarge',
    'kafka.m5.12xlarge',
    'kafka.m5.24xlarge',
] as const

export const AWS_MSK_DEFAULT_KAFKA_VERSION = '3.6.1'
export const AWS_MSK_DEFAULT_INSTANCE_TYPE = 'kafka.m5.large'
/** Floci requires server.properties; the form provides a default so a minimal create still works. */
export const AWS_MSK_DEFAULT_SERVER_PROPERTIES = 'auto.create.topics.enable=true'

/**
 * Clusters and broker configurations share one table, told apart by `Kind`. A
 * cluster's Kafka version and broker count sit in the cluster columns; a
 * configuration's latest revision sits in its own column.
 */
const awsMskColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'clusterType', label: 'Cluster type', path: 'metadata.clusterType'},
    {name: 'kafkaVersion', label: 'Kafka version', path: 'metadata.kafkaVersion'},
    {name: 'brokers', label: 'Brokers', path: 'metadata.numberOfBrokerNodes'},
    {name: 'latestRevision', label: 'Latest revision', path: 'metadata.latestRevision'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const awsMskActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List clusters and configurations', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create cluster or configuration', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect cluster or configuration', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete cluster or configuration', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * Amazon MSK through Floci core, which serves the kafka REST-JSON API. Clusters
 * are provisioned (serverless clusters are listed but not created here), and
 * broker configurations are created with their server.properties. Topic and
 * record access, SCRAM mutation and cluster policies are not offered: inspect
 * reads a cluster's state, bootstrap brokers, broker nodes and associated SCRAM
 * secrets, and a configuration's revisions.
 */
export function awsMskSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'managedkafka',
        displayName: 'MSK',
        fields: [
            {
                name: 'resourceType',
                label: 'Resource type',
                type: 'select',
                required: true,
                defaultValue: 'cluster',
                description: 'Create a provisioned cluster, or a broker configuration.',
                options: [
                    {label: 'Cluster', value: 'cluster', submitLabel: 'Create cluster'},
                    {label: 'Configuration', value: 'configuration', submitLabel: 'Create configuration'},
                ],
            },
            {
                name: 'clusterName',
                label: 'Cluster name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'cluster'},
                visibleWhen: {field: 'resourceType', equals: 'cluster'},
                description: AWS_MSK_CLUSTER_NAME_MESSAGE,
                validation: {
                    minLength: 1,
                    maxLength: 64,
                    message: AWS_MSK_CLUSTER_NAME_MESSAGE,
                },
            },
            {
                name: 'kafkaVersion',
                label: 'Kafka version',
                type: 'text',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'cluster'},
                defaultValue: AWS_MSK_DEFAULT_KAFKA_VERSION,
                description: `Defaults to ${AWS_MSK_DEFAULT_KAFKA_VERSION}.`,
            },
            {
                name: 'numberOfBrokerNodes',
                label: 'Broker nodes',
                type: 'text',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'cluster'},
                defaultValue: '1',
                description: 'Defaults to 1.',
                validation: {pattern: '^[1-9][0-9]*$', message: 'Broker nodes must be a positive whole number.'},
            },
            {
                name: 'instanceType',
                label: 'Broker instance type',
                type: 'select',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'cluster'},
                defaultValue: AWS_MSK_DEFAULT_INSTANCE_TYPE,
                options: AWS_MSK_INSTANCE_TYPES.map((value) => ({label: value, value})),
            },
            {
                name: 'clientSubnets',
                label: 'Client subnets',
                type: 'text',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'cluster'},
                description: 'Optional comma-separated subnet ids. The local runtime defaults them.',
            },
            {
                name: 'configurationName',
                label: 'Configuration name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'configuration'},
                visibleWhen: {field: 'resourceType', equals: 'configuration'},
                description: AWS_MSK_CONFIGURATION_NAME_MESSAGE,
                validation: {
                    minLength: 1,
                    pattern: AWS_MSK_CONFIGURATION_NAME_PATTERN,
                    message: AWS_MSK_CONFIGURATION_NAME_MESSAGE,
                },
            },
            {
                name: 'serverProperties',
                label: 'Server properties',
                type: 'textarea',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'configuration'},
                visibleWhen: {field: 'resourceType', equals: 'configuration'},
                defaultValue: AWS_MSK_DEFAULT_SERVER_PROPERTIES,
                description: 'Broker server.properties, one setting per line.',
            },
            {
                name: 'kafkaVersions',
                label: 'Kafka versions',
                type: 'text',
                required: false,
                visibleWhen: {field: 'resourceType', equals: 'configuration'},
                description: 'Optional comma-separated Kafka versions this configuration targets.',
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: awsMskActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsMskColumns,
    }
}

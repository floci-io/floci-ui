import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/** RabbitMQ versions Floci documents for Amazon MQ; the first is the default. */
export const AWS_MQ_ENGINE_VERSIONS = ['3.13', '4.2', '4.3']
export const AWS_MQ_DEFAULT_HOST_INSTANCE_TYPE = 'mq.t3.micro'

/** Broker names: 1-50 letters, numbers, hyphens, underscores or tildes, as CreateBroker documents. */
export const AWS_MQ_BROKER_NAME_PATTERN = '^[A-Za-z0-9_~\\-]{1,50}$'
export const AWS_MQ_BROKER_NAME_MESSAGE = 'Use 1-50 letters, numbers, hyphens, underscores, or tildes.'

/** Floci refuses a broker password shorter than the minimum, as Amazon MQ does. */
export const AWS_MQ_PASSWORD_MIN_LENGTH = 12
export const AWS_MQ_PASSWORD_MAX_LENGTH = 250
export const AWS_MQ_PASSWORD_MESSAGE = 'Use a password of 12 to 250 characters.'

/**
 * Brokers and their configurations share one table, told apart by `Kind`. The
 * engine version is left to the inspector: ListBrokers does not return it, and
 * a column that is empty for every broker would only mislead.
 */
const awsMqColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'engineType', label: 'Engine', path: 'metadata.engineType'},
    {name: 'hostInstanceType', label: 'Instance type', path: 'metadata.hostInstanceType'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const awsMqActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List brokers and configurations', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create broker', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect broker or configuration', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete broker or configuration', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * Amazon MQ through Floci core. Floci emulates RabbitMQ brokers in the
 * SINGLE_INSTANCE deployment mode only, so the console creates that and nothing
 * else. Configurations are listed, inspected with their latest revision, and
 * deleted; the runtime refuses to delete one a broker holds. Users, reboot,
 * tags and configuration revisions are not offered.
 */
export function awsMqSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'messagebroker',
        displayName: 'Amazon MQ',
        fields: [
            {
                name: 'brokerName',
                label: 'Broker name',
                type: 'text',
                required: true,
                description: AWS_MQ_BROKER_NAME_MESSAGE,
                validation: {
                    minLength: 1,
                    maxLength: 50,
                    pattern: AWS_MQ_BROKER_NAME_PATTERN,
                    message: AWS_MQ_BROKER_NAME_MESSAGE,
                },
            },
            {
                name: 'engineVersion',
                label: 'RabbitMQ version',
                type: 'select',
                required: true,
                defaultValue: AWS_MQ_ENGINE_VERSIONS[0],
                description: 'Floci runs its configured RabbitMQ image whatever the version, so this sets the version the broker reports.',
                options: AWS_MQ_ENGINE_VERSIONS.map((value) => ({label: value, value})),
            },
            {
                name: 'hostInstanceType',
                label: 'Instance type',
                type: 'text',
                required: false,
                defaultValue: AWS_MQ_DEFAULT_HOST_INSTANCE_TYPE,
            },
            {
                name: 'username',
                label: 'Admin username',
                type: 'text',
                required: true,
                description: 'The broker administrator, seeded into the RabbitMQ container.',
            },
            {
                name: 'password',
                label: 'Admin password',
                type: 'password',
                required: true,
                description: AWS_MQ_PASSWORD_MESSAGE,
                validation: {minLength: AWS_MQ_PASSWORD_MIN_LENGTH, maxLength: AWS_MQ_PASSWORD_MAX_LENGTH, message: AWS_MQ_PASSWORD_MESSAGE},
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: awsMqActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsMqColumns,
    }
}

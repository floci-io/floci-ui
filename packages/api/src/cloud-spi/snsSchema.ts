import type {ServiceSchema} from './types'

export function awsSnsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'sns',
        displayName: 'Amazon SNS',
        resourceName: 'topics',
        fields: [
            {
                name: 'name',
                label: 'Topic name',
                type: 'text',
                required: true,
                description: 'Up to 256 letters, numbers, hyphens, or underscores. FIFO topics end in .fifo.',
                validation: {
                    pattern: '^(?:[A-Za-z0-9_\\-]{1,256}|[A-Za-z0-9_\\-]{1,251}\\.fifo)$',
                    maxLength: 256,
                    message: 'Use a valid SNS topic name, with .fifo only as the FIFO suffix.',
                },
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'type', label: 'Type'},
            {name: 'arn', label: 'ARN', path: 'metadata.arn', format: 'code'},
            {name: 'region', label: 'Region'},
        ],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List topics', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create topic', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect topic', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete topic', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
    }
}

const ociNotificationKinds = [
    {value: 'topic', label: 'Topic', submitLabel: 'Create topic'},
    {value: 'subscription', label: 'Subscription', submitLabel: 'Create subscription'},
]

/**
 * OCI Notifications: topics, and the subscriptions that deliver a topic's
 * messages. Subscriptions are rows of their own, picked from a topic, the way
 * Service Bus subscriptions are.
 */
export function ociNotificationsSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'sns',
        displayName: 'OCI Notifications',
        resourceName: 'topics and subscriptions',
        fields: [
            {name: 'kind', label: 'Resource type', type: 'select', required: true, defaultValue: 'topic', options: ociNotificationKinds},
            {
                name: 'name',
                label: 'Topic name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'kind', equals: 'topic'},
                visibleWhen: {field: 'kind', equals: 'topic'},
                description: '1-256 letters, numbers, hyphens or underscores. Unique in the tenancy.',
                validation: {
                    pattern: '^[A-Za-z0-9_\\-]{1,256}$',
                    maxLength: 256,
                    message: 'Use 1-256 letters, numbers, hyphens or underscores.',
                },
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                visibleWhen: {field: 'kind', equals: 'topic'},
            },
            {
                name: 'topicId',
                label: 'Topic',
                type: 'select',
                required: false,
                optionsFrom: 'topic',
                requiredWhen: {field: 'kind', equals: 'subscription'},
                visibleWhen: {field: 'kind', equals: 'subscription'},
            },
            {
                name: 'protocol',
                label: 'Protocol',
                type: 'select',
                required: false,
                defaultValue: 'HTTPS',
                requiredWhen: {field: 'kind', equals: 'subscription'},
                visibleWhen: {field: 'kind', equals: 'subscription'},
                options: [
                    {value: 'HTTPS', label: 'HTTPS'},
                    {value: 'ORACLE_FUNCTIONS', label: 'Function'},
                    {value: 'EMAIL', label: 'Email'},
                ],
            },
            {
                name: 'endpoint',
                label: 'Endpoint',
                type: 'text',
                required: false,
                span: true,
                requiredWhen: {field: 'kind', equals: 'subscription'},
                visibleWhen: {field: 'kind', equals: 'subscription'},
                description: 'An https URL, a function OCID or an email address, by protocol. HTTPS and email subscriptions stay pending until confirmed; a function subscription is active at once.',
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        filters: [
            {name: 'search', label: 'Search', type: 'text', required: false},
            {name: 'kind', label: 'Resource type', type: 'select', required: false, options: [
                {value: 'topic', label: 'Topics'},
                {value: 'subscription', label: 'Subscriptions'},
            ]},
        ],
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'type', label: 'Type'},
            {name: 'status', label: 'State', format: 'badge'},
            {name: 'protocol', label: 'Protocol', path: 'metadata.protocol', emptyText: '-'},
            {name: 'topicName', label: 'Topic', path: 'metadata.topicName', emptyText: '-'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
        ],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List topics and subscriptions', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create topic or subscription', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect topic or subscription', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete topic or subscription', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
    }
}

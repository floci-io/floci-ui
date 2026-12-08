import type {CapabilitySchema, ResourceActionName, ServiceSchema} from './types'

const resourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List resources', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create resource', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete resource', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect resource', enabled: true, status: 'available', runtimeRequired: true},
]

export function azureServiceBusSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'messaging',
        displayName: 'Service Bus',
        resourceName: 'namespaces, queues, topics and subscriptions',
        fields: [
            {name: 'kind', label: 'Resource type', type: 'select', required: true, defaultValue: 'namespace', options: [
                {value: 'namespace', label: 'Namespace', submitLabel: 'Create namespace'},
                {value: 'queue', label: 'Queue', submitLabel: 'Create queue'},
                {value: 'topic', label: 'Topic', submitLabel: 'Create topic'},
                {value: 'subscription', label: 'Subscription', submitLabel: 'Create subscription'},
            ]},
            {name: 'resourceGroup', label: 'Resource group', type: 'text', required: false, requiredWhen: {field: 'kind', equals: 'namespace'}, visibleWhen: {field: 'kind', equals: 'namespace'}},
            {name: 'location', label: 'Location', type: 'text', required: false, visibleWhen: {field: 'kind', equals: 'namespace'}},
            ...(['queue', 'topic', 'subscription'] as const).map(kind => ({
                name: `${kind}ParentId`, label: kind === 'subscription' ? 'Topic' : 'Namespace',
                type: 'select' as const, required: false,
                requiredWhen: {field: 'kind', equals: kind}, visibleWhen: {field: 'kind', equals: kind},
                optionsFrom: kind === 'subscription' ? 'servicebus-topic' : 'servicebus-namespace',
                optionsState: 'armChildParent',
                description: 'Select an ARM resource. Legacy namespaces cannot manage children through ARM.',
            })),

            {name: 'namespaceName', label: 'Name', type: 'text', required: true},
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'status', label: 'Status'},
            {name: 'type', label: 'Type'},
            {name: 'namespace', label: 'Namespace', path: 'metadata.namespace'},
            {name: 'parentId', label: 'Parent id', path: 'metadata.parentId'},
        ],
    }
}

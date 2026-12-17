import type {ServiceSchema} from './types'

export const GCP_QUEUE_ID_PATTERN = '^[A-Za-z0-9\\-]{1,100}$'

export function gcpCloudTasksSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'tasks',
        displayName: 'Cloud Tasks queues',
        resourceName: 'queues',
        fields: [
            {
                name: 'name',
                label: 'Queue name',
                type: 'text',
                required: true,
                description: '1-100 letters, digits or hyphens.',
                validation: {pattern: GCP_QUEUE_ID_PATTERN, maxLength: 100, message: 'Use 1-100 letters, digits or hyphens.'},
            },
            {
                name: 'maxDispatchesPerSecond',
                label: 'Max dispatches per second',
                type: 'text',
                required: false,
                description: 'Up to 500. Leave empty for the runtime default.',
                validation: {pattern: '^(?:(?:[1-9][0-9]?|[1-4][0-9]{2})(?:\\.[0-9]+)?|500|0\\.[0-9]*[1-9][0-9]*)$', message: 'Use a positive number up to 500.'},
            },
            {
                name: 'maxConcurrentDispatches',
                label: 'Max concurrent dispatches',
                type: 'text',
                required: false,
                description: 'Up to 5000. Leave empty for the runtime default.',
                validation: {pattern: '^(?:[1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$', message: 'Use a whole number up to 5000.'},
            },
        ],
        updateFields: [
            {
                name: 'state',
                label: 'Queue state',
                type: 'select',
                required: true,
                valuePath: 'metadata.state',
                description: 'A paused queue keeps its tasks and dispatches none.',
                options: [
                    {label: 'Running', value: 'running'},
                    {label: 'Paused', value: 'paused'},
                ],
            },
        ],
        actions: ['list', 'create', 'update', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List queues', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create queue', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'update', label: 'Pause or resume queue', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete queue', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect queue', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'purgeQueue', label: 'Purge queue', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Queue'},
            {name: 'status', label: 'State', format: 'badge'},
            {name: 'maxDispatchesPerSecond', label: 'Dispatches/s', path: 'metadata.maxDispatchesPerSecond', emptyText: '-'},
            {name: 'maxConcurrentDispatches', label: 'Concurrent', path: 'metadata.maxConcurrentDispatches', emptyText: '-'},
            {name: 'maxAttempts', label: 'Max attempts', path: 'metadata.maxAttempts', emptyText: '-'},
            {name: 'region', label: 'Location'},
        ],
    }
}

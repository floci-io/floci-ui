import type {ServiceSchema} from './types'

export function azureMonitorSchema(): ServiceSchema {
    return {
        cloud: 'azure', service: 'cloudwatch', displayName: 'Azure Monitor',
        resourceName: 'workspaces and Application Insights components',
        fields: [
            {name: 'name', label: 'Name', type: 'text', required: true},
            {name: 'resourceGroup', label: 'Resource group', type: 'text', required: true},
            {name: 'location', label: 'Location', type: 'text', required: false},
            {name: 'retentionInDays', label: 'Retention (days)', type: 'text', required: false, defaultValue: '30'},
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: [
            {name: 'list', label: 'List resources', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'create', label: 'Create workspace', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'inspect', label: 'Inspect resource', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'delete', label: 'Delete workspace', enabled: true, status: 'available', runtimeRequired: true},
        ]},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Name'}, {name: 'type', label: 'Type'},
            {name: 'status', label: 'State'}, {name: 'region', label: 'Location'},
            {name: 'resourceGroup', label: 'Resource group', path: 'metadata.resourceGroup'},
            {name: 'sku', label: 'SKU', path: 'metadata.sku'},
        ],
    }
}

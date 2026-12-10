import type {ServiceSchema} from './types'

export function azureSearchSchema(): ServiceSchema {
    return {
        cloud: 'azure', service: 'search', displayName: 'AI Search',
        resourceName: 'search services',
        fields: [
            {name: 'name', label: 'Name', type: 'text', required: true},
            {name: 'resourceGroup', label: 'Resource group', type: 'text', required: true},
            {name: 'location', label: 'Location', type: 'text', required: false},
            {name: 'sku', label: 'SKU', type: 'select', required: false, defaultValue: 'basic', options: ['free', 'basic', 'standard', 'standard2', 'standard3', 'storage_optimized_l1', 'storage_optimized_l2'].map(value => ({value, label: value}))},
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: [
            {name: 'list', label: 'List resources', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'create', label: 'Create search service', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'inspect', label: 'Inspect resource', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'delete', label: 'Delete search service', enabled: true, status: 'available', runtimeRequired: true},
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

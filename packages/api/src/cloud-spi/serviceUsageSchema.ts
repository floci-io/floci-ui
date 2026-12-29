import type {ServiceSchema, TableColumnSchema} from './types'

/** Service names are DNS names, such as `run.googleapis.com`. */
export const GCP_SERVICE_NAME_PATTERN = '^[a-z][a-z0-9\\-]*(?:\\.[a-z0-9\\-]+)+$'
export const GCP_SERVICE_NAME_MESSAGE = 'Use the API name, for example run.googleapis.com: lowercase letters, digits, hyphens and dots.'
export const GCP_SERVICE_STATES = ['ENABLED', 'DISABLED'] as const

const gcpServiceUsageColumns: TableColumnSchema[] = [
    {name: 'name', label: 'API'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'title', label: 'Title', path: 'metadata.title', emptyText: '-'},
    {name: 'project', label: 'Project', path: 'metadata.project', emptyText: '-'},
]

/**
 * Service Usage: the APIs a project has enabled. Floci-GCP lists only the APIs it
 * has tracked (enabled, or disabled after being enabled), plus its default-enabled set when
 * enforcement is on, not Google's whole catalog.
 */
export function gcpServiceUsageSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'serviceusage',
        displayName: 'Enabled APIs',
        resourceName: 'APIs',
        notice:
            'The enabled or disabled state is recorded but not enforced, unless Floci-GCP runs with FLOCI_GCP_SERVICES_SERVICEUSAGE_ENFORCEMENT_ENABLED=true. The runtime does not report that setting, so the console cannot tell which way it is set.',
        fields: [
            {
                name: 'service',
                label: 'API name',
                type: 'text',
                required: true,
                span: true,
                description: 'The API to enable in the default project, for example run.googleapis.com. Enabling one that is already enabled changes nothing.',
                validation: {pattern: GCP_SERVICE_NAME_PATTERN, minLength: 3, maxLength: 253, message: GCP_SERVICE_NAME_MESSAGE},
            },
        ],
        updateFields: [
            {
                name: 'state',
                label: 'State',
                type: 'select',
                required: true,
                valuePath: 'status',
                options: GCP_SERVICE_STATES.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'update', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List APIs', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Enable API', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'update', label: 'Enable or disable API', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect API', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [
            {name: 'search', label: 'Search', type: 'text', required: false},
            {
                name: 'state',
                label: 'State',
                type: 'select',
                required: false,
                options: GCP_SERVICE_STATES.map((value) => ({label: value, value})),
            },
        ],
        columns: gcpServiceUsageColumns,
    }
}

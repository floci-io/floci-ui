import {CONTAINER_APP_LOCATIONS} from './containersSchema'
import type {ServiceSchema, TableColumnSchema} from './types'

/** App Service names: 2 to 60 characters, letters, digits and hyphens, no hyphen at either end. */
export const WEB_APP_NAME_PATTERN = '^[A-Za-z0-9](?:[A-Za-z0-9\\-]{0,58}[A-Za-z0-9])$'
export const WEB_APP_NAME_MESSAGE = 'Use 2 to 60 letters, digits or hyphens, and do not start or end with a hyphen.'
export const WEB_APP_LOCATIONS = CONTAINER_APP_LOCATIONS

const azureWebAppColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Web app'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'plan', label: 'Plan', path: 'metadata.plan', emptyText: '-'},
    {name: 'defaultHostName', label: 'Default hostname', path: 'metadata.defaultHostName', format: 'code', emptyText: '-'},
    {name: 'kind', label: 'Kind', path: 'metadata.kind', emptyText: '-'},
]

/**
 * Azure App Service web apps (`Microsoft.Web/sites`). Function Apps share the
 * resource type and stay on the Serverless row.
 */
export function azureWebAppsSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'webapps',
        displayName: 'App Service',
        resourceName: 'web apps',
        fields: [
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {pattern: WEB_APP_NAME_PATTERN, minLength: 2, maxLength: 60, message: WEB_APP_NAME_MESSAGE},
            },
            {
                name: 'resourceGroup',
                label: 'Resource Group',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Must already exist: create one in Resource Groups.',
            },
            {
                name: 'image',
                label: 'Container image',
                type: 'text',
                required: true,
                span: true,
                group: 'Required',
                description: 'The image the web app runs, for example nginx:1.27. Floci-AZ pulls it on the first request to the site.',
            },
            {
                name: 'plan',
                label: 'App Service plan',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Name of an existing plan in the same resource group. The runtime also accepts an app without one.',
            },
            {
                name: 'port',
                label: 'Container port',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Sent as the WEBSITES_PORT app setting. App Service uses 80 when it is unset.',
                validation: {pattern: '^[0-9]{1,5}$', message: 'Enter a port between 1 and 65535.'},
            },
            {
                name: 'location',
                label: 'Location',
                type: 'select',
                required: false,
                group: 'Optional',
                description: "Defaults to the emulator's location, eastus unless it sets another.",
                options: WEB_APP_LOCATIONS.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List web apps', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create web app', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete web app', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect web app', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: azureWebAppColumns,
    }
}

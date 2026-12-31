import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

export const OCI_EVENT_ACTION_TYPES = ['ONS', 'OSS', 'FAAS'] as const
export type OciEventActionType = (typeof OCI_EVENT_ACTION_TYPES)[number]

export const OCI_EVENT_RULE_STATES = ['ACTIVE', 'INACTIVE'] as const

const ociEventsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Rule'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'condition', label: 'Condition', path: 'metadata.condition', format: 'code', emptyText: '-'},
    {name: 'region', label: 'Region'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const ociEventsFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
    {
        name: 'state',
        label: 'State',
        type: 'select',
        required: false,
        options: OCI_EVENT_RULE_STATES.map((value) => ({label: value, value})),
    },
]

const ociEventsResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List rules', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create rule', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'update', label: 'Enable or disable rule', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete rule', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect rule', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * OCI Events rules: create takes a name, a JSON condition and one delivery
 * action (Notifications topic, Streaming stream or Functions function OCID);
 * rules can be enabled or disabled from the row.
 */
export function ociEventsSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'events',
        displayName: 'OCI Events',
        resourceName: 'rules',
        fields: [
            {
                name: 'name',
                label: 'Rule name',
                type: 'text',
                required: true,
                group: 'Rule',
                validation: {
                    minLength: 1,
                    maxLength: 255,
                    message: 'Use 1 to 255 characters.',
                },
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                group: 'Rule',
            },
            {
                name: 'isEnabled',
                label: 'State',
                type: 'select',
                required: false,
                defaultValue: 'true',
                group: 'Rule',
                options: [
                    {value: 'true', label: 'Enabled'},
                    {value: 'false', label: 'Disabled'},
                ],
            },
            {
                name: 'condition',
                label: 'Condition (JSON)',
                type: 'textarea',
                required: true,
                span: true,
                group: 'Rule',
                defaultValue: '{}',
                description: 'JSON object matching emitted events, for example {"eventType":["com.oraclecloud.objectstorage.createbucket"]}. Use {} to match every event.',
            },
            {
                name: 'actionType',
                label: 'Action type',
                type: 'select',
                required: true,
                defaultValue: 'ONS',
                group: 'Action',
                description: 'The destination service (Notifications, Streaming or Functions) must be running in Floci-OCI for events to be delivered. Saving an active rule does not guarantee delivery while its target service is disabled.',
                options: [
                    {value: 'ONS', label: 'Notifications topic (ONS)'},
                    {value: 'OSS', label: 'Streaming stream (OSS)'},
                    {value: 'FAAS', label: 'Functions function (FAAS)'},
                ],
            },
            {
                name: 'topicId',
                label: 'Topic OCID',
                type: 'text',
                required: false,
                span: true,
                requiredWhen: {field: 'actionType', equals: 'ONS'},
                visibleWhen: {field: 'actionType', equals: 'ONS'},
                group: 'Action',
                description: 'OCID of the Notifications topic that receives matched events.',
            },
            {
                name: 'streamId',
                label: 'Stream OCID',
                type: 'text',
                required: false,
                span: true,
                requiredWhen: {field: 'actionType', equals: 'OSS'},
                visibleWhen: {field: 'actionType', equals: 'OSS'},
                group: 'Action',
                description: 'OCID of the Streaming stream that receives matched events.',
            },
            {
                name: 'functionId',
                label: 'Function OCID',
                type: 'text',
                required: false,
                span: true,
                requiredWhen: {field: 'actionType', equals: 'FAAS'},
                visibleWhen: {field: 'actionType', equals: 'FAAS'},
                group: 'Action',
                description: 'OCID of the Functions function invoked with matched events.',
            },
        ],
        updateFields: [
            {
                name: 'isEnabled',
                label: 'State',
                type: 'select',
                required: true,
                valuePath: 'metadata.isEnabled',
                description: 'Enable or disable this Events rule.',
                options: [
                    {value: 'true', label: 'Enabled'},
                    {value: 'false', label: 'Disabled'},
                ],
            },
        ],
        actions: ['list', 'create', 'update', 'delete', 'inspect'],
        capabilities: {resourceActions: ociEventsResourceActions},
        filters: ociEventsFilters,
        columns: ociEventsColumns,
    }
}

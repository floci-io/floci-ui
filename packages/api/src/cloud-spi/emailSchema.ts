import type {CapabilitySchema, CloudProvider, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

const emailColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Subject'},
    {name: 'source', label: 'From', path: 'metadata.source', format: 'code'},
    {name: 'to', label: 'To', path: 'metadata.toAddresses', format: 'list'},
    {name: 'messageType', label: 'Type', path: 'metadata.messageType', format: 'badge'},
    {name: 'createdAt', label: 'Captured at', format: 'datetime'},
]

const emailFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

const emailResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List captured emails', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect email content', enabled: true, status: 'available', runtimeRequired: false},
]

export function awsSesEmailSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'email',
        displayName: 'SES Mailbox',
        resourceName: 'emails',
        fields: [],
        actions: ['list', 'inspect'],
        capabilities: {resourceActions: emailResourceActions},
        filters: emailFilters,
        columns: emailColumns,
    }
}

const azureEmailColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Subject'},
    {name: 'source', label: 'From', path: 'metadata.source', format: 'code'},
    {name: 'recipients', label: 'Recipients', path: 'metadata.toCount'},
    {name: 'status', label: 'Status', format: 'badge'},
    {name: 'createdAt', label: 'Sent at', format: 'datetime'},
]

const azureEmailResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List captured emails', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Send test email', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect email content', enabled: true, status: 'available', runtimeRequired: true},
]

export function azureCommunicationEmailSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'email',
        displayName: 'Communication Email',
        resourceName: 'emails',
        fields: [
            {name: 'senderAddress', label: 'From', type: 'text', required: true, description: 'Sender address, such as DoNotReply@example.com.'},
            {name: 'to', label: 'To', type: 'text', required: true, description: 'One or more recipient addresses, separated by commas.'},
            {name: 'subject', label: 'Subject', type: 'text', required: true},
            {name: 'plainText', label: 'Message', type: 'textarea', required: true, span: true},
        ],
        actions: ['list', 'create', 'inspect'],
        capabilities: {resourceActions: azureEmailResourceActions},
        filters: [{name: 'search', label: 'Search subject or sender', type: 'text', required: false}],
        columns: azureEmailColumns,
    }
}

export function emailSchemaFor(cloud: CloudProvider): ServiceSchema | null {
    if (cloud === 'aws') return awsSesEmailSchema()
    if (cloud === 'azure') return azureCommunicationEmailSchema()
    return null
}

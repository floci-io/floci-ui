import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

const noSqlFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

const noSqlColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'engine', label: 'Engine'},
    {name: 'status', label: 'Status'},
    {name: 'createdAt', label: 'Created at', format: 'datetime'},
]

export function azureNoSqlSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'nosql',
        displayName: 'Azure Cosmos DB NoSQL',
        resourceName: 'databases',
        fields: [
            {
                name: 'databaseName',
                label: 'Database name',
                type: 'text',
                required: true,
                validation: {
                    minLength: 1,
                    maxLength: 255,
                    pattern: '^[A-Za-z0-9._\\-]+$',
                    message: 'Use letters, numbers, dot, underscore, or dash.',
                },
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List Cosmos databases', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create Cosmos database', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete Cosmos database', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: noSqlFilters,
        columns: noSqlColumns,
    }
}

const gcpFirestoreColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Collection'},
    {name: 'documentCount', label: 'Documents', path: 'metadata.documentCount'},
    {name: 'database', label: 'Database', path: 'metadata.database', format: 'code'},
]

export function gcpNoSqlSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'nosql',
        displayName: 'Firestore',
        resourceName: 'collections',
        fields: [
            {
                name: 'collectionId',
                label: 'Collection ID',
                type: 'text',
                required: true,
                description: 'Up to 1500 bytes. A Firestore collection exists once it holds a document, so creating one also creates its first document.',
                validation: {
                    minLength: 1,
                    maxLength: 1500,
                    pattern: '^(?!\\.{1,2}$)(?!__.*__$)[^\\/]+$',
                    message: 'Use 1 to 1500 bytes without "/", not "." or "..", and not of the form __name__.',
                },
            },
            {
                name: 'documentId',
                label: 'Document ID',
                type: 'text',
                required: false,
                description: 'Up to 1500 bytes. Leave empty to let Firestore generate an ID.',
                validation: {
                    maxLength: 1500,
                    pattern: '^((?!\\.{1,2}$)(?!__.*__$)[^\\/]+)?$',
                    message: 'Use up to 1500 bytes without "/", not "." or "..", and not of the form __name__.',
                },
            },
            {
                name: 'document',
                label: 'Document (JSON)',
                type: 'textarea',
                required: false,
                span: true,
                description: 'A JSON object with the fields of the first document. Empty creates a document with no fields.',
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List collections', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create collection', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete collection', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect collection', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: noSqlFilters,
        columns: gcpFirestoreColumns,
    }
}

export function ociNoSqlSchema(): ServiceSchema {
    return {
        cloud: 'oci', service: 'nosql', displayName: 'NoSQL Database', resourceName: 'tables',
        fields: [
            {name: 'name', label: 'Table name', type: 'text', required: true},
            {name: 'ddlStatement', label: 'DDL statement', type: 'textarea', required: true, description: 'Complete CREATE TABLE statement, including its primary key. The table name must match the name above.'},
            {name: 'readUnits', label: 'Read units', type: 'text', required: false, defaultValue: '1'},
            {name: 'writeUnits', label: 'Write units', type: 'text', required: false, defaultValue: '1'},
            {name: 'storageInGBs', label: 'Storage (GB)', type: 'text', required: false, defaultValue: '1'},
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: ['list', 'create', 'inspect', 'delete'].map(name => ({name: name as 'list' | 'create' | 'inspect' | 'delete', label: `${name[0].toUpperCase()}${name.slice(1)} table`, enabled: true, status: 'available' as const, runtimeRequired: true}))},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Table'}, {name: 'status', label: 'State'},
            {name: 'capacityMode', label: 'Capacity', path: 'metadata.tableLimits.capacityMode'},
            {name: 'readUnits', label: 'Read units', path: 'metadata.tableLimits.maxReadUnits'},
            {name: 'writeUnits', label: 'Write units', path: 'metadata.tableLimits.maxWriteUnits'},
            {name: 'storage', label: 'Storage (GB)', path: 'metadata.tableLimits.maxStorageInGBs'},
        ],
    }
}

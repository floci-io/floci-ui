import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

/**
 * ECR repository names: lowercase path segments of letters and digits joined by
 * single dots, underscores or hyphens, 2 to 256 characters. The hyphen is
 * escaped because browsers compile a `pattern` attribute with the `v` flag,
 * which rejects an unescaped `-` in a character class.
 */
export const ECR_REPOSITORY_NAME_PATTERN = '^(?:[a-z0-9]+(?:[._\\-][a-z0-9]+)*/)*[a-z0-9]+(?:[._\\-][a-z0-9]+)*$'
export const ECR_REPOSITORY_NAME_MIN_LENGTH = 2
export const ECR_REPOSITORY_NAME_MAX_LENGTH = 256
export const ECR_TAG_MUTABILITY_VALUES = ['MUTABLE', 'IMMUTABLE'] as const

const ecrColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Repository'},
    {name: 'repositoryUri', label: 'URI', path: 'metadata.repositoryUri', format: 'code', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
    {name: 'imageTagMutability', label: 'Tag mutability', path: 'metadata.imageTagMutability', format: 'badge'},
    {name: 'scanOnPush', label: 'Scan on Push', path: 'metadata.scanOnPush', format: 'boolean', emptyText: '-'},
    {name: 'encryptionType', label: 'Encryption', path: 'metadata.encryptionType', emptyText: '-'},
]

const registryFilters: FieldSchema[] = [{name: 'search', label: 'Search', type: 'text', required: false}]

export function awsRegistrySchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'registry',
        displayName: 'ECR Repositories',
        resourceName: 'repositories',
        fields: [
            {
                name: 'repositoryName',
                label: 'Repository name',
                type: 'text',
                required: true,
                span: true,
                description: 'Lowercase letters, digits, and . _ - separators; use / for namespaces, e.g. team/app.',
                validation: {
                    pattern: ECR_REPOSITORY_NAME_PATTERN,
                    minLength: ECR_REPOSITORY_NAME_MIN_LENGTH,
                    maxLength: ECR_REPOSITORY_NAME_MAX_LENGTH,
                    message: 'Use lowercase letters and digits separated by single dots, underscores, hyphens or slashes.',
                },
            },
            {
                name: 'imageTagMutability',
                label: 'Tag mutability',
                type: 'select',
                required: false,
                defaultValue: 'MUTABLE',
                description: 'An immutable repository refuses a push that would move an existing tag.',
                options: ECR_TAG_MUTABILITY_VALUES.map((value) => ({label: value, value})),
            },
            {
                name: 'scanOnPush',
                label: 'Scan on Push',
                type: 'select',
                required: false,
                defaultValue: 'false',
                description: 'Stored on the repository. The local runtime does not scan images.',
                options: [
                    {label: 'Disabled', value: 'false'},
                    {label: 'Enabled', value: 'true'},
                ],
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List repositories', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create repository', enabled: true, status: 'available', runtimeRequired: true},
                {
                    name: 'delete',
                    label: 'Delete repository and its images',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {name: 'inspect', label: 'Inspect repository', enabled: true, status: 'available', runtimeRequired: true},
            ],
            // A repository is itself the collection of its images, so the store is flat.
            itemActions: [
                {name: 'list', label: 'List images', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete image', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: registryFilters,
        columns: ecrColumns,
    }
}

/** Real ACR names: 5 to 50 alphanumerics. The local runtime accepts anything, so the check lives here. */
export const ACR_NAME_PATTERN = '^[a-zA-Z0-9]{5,50}$'
export const ACR_NAME_MESSAGE = 'Use 5 to 50 letters and digits, with no hyphens or other separators.'
export const ACR_SKUS = ['Basic', 'Standard', 'Premium'] as const
export const ACR_LOCATIONS = ['eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope'] as const

/** The admin credentials are deliberately absent: the console never lists them. */
const azureRegistryColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Registry'},
    {name: 'loginServer', label: 'Login server', path: 'metadata.loginServer', format: 'code', emptyText: '-'},
    {name: 'sku', label: 'SKU', path: 'metadata.sku', format: 'badge', emptyText: '-'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'adminUserEnabled', label: 'Admin user', path: 'metadata.adminUserEnabled', format: 'boolean', emptyText: '-'},
    {name: 'region', label: 'Location'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
    {name: 'resourceGroup', label: 'Resource Group', path: 'metadata.resourceGroup'},
]

export function azureRegistrySchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'registry',
        displayName: 'Container Registry',
        resourceName: 'registries',
        fields: [
            {
                name: 'name',
                label: 'Registry name',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Globally unique. The name is checked for availability before the registry is created.',
                validation: {pattern: ACR_NAME_PATTERN, minLength: 5, maxLength: 50, message: ACR_NAME_MESSAGE},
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
                name: 'sku',
                label: 'SKU',
                type: 'select',
                required: false,
                group: 'Optional',
                defaultValue: 'Basic',
                description: 'The local runtime accepts every tier and treats them alike.',
                options: ACR_SKUS.map((value) => ({label: value, value})),
            },
            {
                name: 'location',
                label: 'Location',
                type: 'select',
                required: false,
                group: 'Optional',
                description: "Defaults to the emulator's location, eastus unless it sets another.",
                options: ACR_LOCATIONS.map((value) => ({label: value, value})),
            },
            {
                name: 'adminUserEnabled',
                label: 'Admin user',
                type: 'select',
                required: false,
                group: 'Optional',
                defaultValue: 'false',
                description: 'Issues admin credentials on the runtime. They are never shown in the console.',
                options: [
                    {label: 'Disabled', value: 'false'},
                    {label: 'Enabled', value: 'true'},
                ],
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List registries', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create registry', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete registry', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect registry', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: registryFilters,
        columns: azureRegistryColumns,
    }
}

/** OCIR repository names follow the registry grammar: lowercase runs joined by `.`, `_`, `__` or hyphens, and `/` between path components. */
export const OCIR_REPOSITORY_NAME_PATTERN = '^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$'
export const OCIR_REPOSITORY_NAME_MAX_LENGTH = 255

const ociRegistryColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Repository'},
    {name: 'imageCount', label: 'Images', path: 'metadata.imageCount'},
    {name: 'layerCount', label: 'Layers', path: 'metadata.layerCount'},
    {name: 'layersSizeInBytes', label: 'Size', path: 'metadata.layersSizeInBytes', format: 'bytes'},
    {name: 'isPublic', label: 'Public', path: 'metadata.isPublic', format: 'boolean'},
    {name: 'isImmutable', label: 'Immutable', path: 'metadata.isImmutable', format: 'boolean', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

export function ociRegistrySchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'registry',
        displayName: 'Container Registry',
        resourceName: 'repositories',
        fields: [
            {
                name: 'name',
                label: 'Repository name',
                type: 'text',
                required: true,
                span: true,
                description: 'Lowercase letters and digits joined by . _ - or /, e.g. project/app.',
                validation: {
                    pattern: OCIR_REPOSITORY_NAME_PATTERN,
                    minLength: 1,
                    maxLength: OCIR_REPOSITORY_NAME_MAX_LENGTH,
                    message: 'Use lowercase letters and digits separated by single dots, underscores, hyphens or slashes.',
                },
            },
            {
                name: 'isPublic',
                label: 'Access',
                type: 'select',
                required: false,
                defaultValue: 'false',
                options: [
                    {label: 'Private', value: 'false'},
                    {label: 'Public', value: 'true'},
                ],
            },
            {
                name: 'isImmutable',
                label: 'Tag mutability',
                type: 'select',
                required: false,
                defaultValue: 'false',
                description: 'An immutable repository refuses a push that would move an existing tag.',
                options: [
                    {label: 'Mutable', value: 'false'},
                    {label: 'Immutable', value: 'true'},
                ],
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List repositories', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create repository', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete repository and its images', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect repository', enabled: true, status: 'available', runtimeRequired: true},
            ],
            // A repository holds images, and an image holds the versions (tags) that point at it.
            collectionActions: [
                {name: 'list', label: 'List images', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete image', enabled: true, status: 'available', runtimeRequired: true},
            ],
            itemActions: [
                {name: 'list', label: 'List versions', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Remove version', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: registryFilters,
        columns: ociRegistryColumns,
    }
}

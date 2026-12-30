import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/**
 * What the create form makes. A namespace's type is part of the choice, so the
 * VPC field shows for a private DNS namespace only and never on a service form.
 */
export const AWS_CLOUD_MAP_RESOURCE_TYPES = ['httpNamespace', 'publicDnsNamespace', 'privateDnsNamespace', 'service'] as const

/** The kinds of row the list holds, for the kind filter. */
export const AWS_CLOUD_MAP_KINDS = ['namespace', 'service'] as const

/*
 * Name rules from the Cloud Map API model (servicediscovery 2017-03-14). The
 * form checks the loosest of the three namespace rules; the adapter checks the
 * rule of the namespace type picked. Floci checks only that a name is not blank.
 */

/** NamespaceNameHttp: 1 to 1024 printable characters with no spaces, not starting with arn:. */
export const AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_PATTERN = '^(?!arn:)[!-~]{1,1024}$'
export const AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_MESSAGE =
    'Use 1 to 1024 printable characters with no spaces, not starting with arn:.'

/** NamespaceNamePrivate: the same characters, up to 253. */
export const AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_PATTERN = '^(?!arn:)[!-~]{1,253}$'
export const AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_MESSAGE =
    'Use 1 to 253 printable characters with no spaces, not starting with arn:.'

/** NamespaceNamePublic: a domain name of two labels or more, up to 253 characters. */
export const AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_PATTERN =
    '^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9\\-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z0-9]([a-zA-Z0-9\\-]{0,61}[a-zA-Z0-9])?$'
export const AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_MESSAGE =
    'Use a domain name such as example.com, up to 253 characters: labels of letters, digits and hyphens, separated by periods.'

/**
 * ServiceName: up to 127 characters, labels of letters, digits, hyphens and
 * underscores separated by periods. The model also allows a single period.
 */
export const AWS_CLOUD_MAP_SERVICE_NAME_PATTERN =
    '^(?:(?=.{1,127}$)(?:[a-zA-Z0-9_][a-zA-Z0-9_\\-]{0,61}[a-zA-Z0-9_]|[a-zA-Z0-9])'
    + '(?:\\.(?:[a-zA-Z0-9_][a-zA-Z0-9_\\-]{0,61}[a-zA-Z0-9_]|[a-zA-Z0-9]))*|\\.)$'
export const AWS_CLOUD_MAP_SERVICE_NAME_MESSAGE =
    'Use up to 127 characters: labels of letters, digits, hyphens and underscores, separated by periods.'

/** ResourceDescription and the VPC id (a ResourceId) in the API model. */
export const AWS_CLOUD_MAP_DESCRIPTION_MAX_LENGTH = 1024
export const AWS_CLOUD_MAP_VPC_MAX_LENGTH = 64

/**
 * Namespaces and services share one table, told apart by `Kind`. A service row
 * names its namespace and that namespace's type; a namespace row counts its
 * services and, for a DNS namespace, names its hosted zone.
 */
const columns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'namespaceType', label: 'Namespace type', path: 'metadata.namespaceType', emptyText: '-'},
    {name: 'namespace', label: 'Namespace', path: 'metadata.namespaceName', emptyText: '-'},
    {name: 'services', label: 'Services', path: 'metadata.serviceCount', emptyText: '-'},
    {name: 'instances', label: 'Instances', path: 'metadata.instanceCount', emptyText: '-'},
    {name: 'hostedZoneId', label: 'Hosted zone', path: 'metadata.hostedZoneId', format: 'code', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const resourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List namespaces and services', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create namespace or service', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect namespace or service', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete namespace or service', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * AWS Cloud Map through Floci core: HTTP, public DNS and private DNS namespaces,
 * and the services under them. Inspect shows a namespace's services and hosted
 * zone, and a service's registered instances. Registering instances, DNS records
 * and health checks of a service, and updates are not offered.
 */
export function awsCloudMapSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'servicediscovery',
        displayName: 'Cloud Map',
        resourceName: 'namespaces or services',
        fields: [
            {
                name: 'resourceType',
                label: 'Resource type',
                type: 'select',
                required: true,
                defaultValue: 'httpNamespace',
                description: 'Services in an HTTP namespace are found with API calls. A DNS namespace also gets a Route 53 hosted zone, public or private to a VPC.',
                options: [
                    {label: 'HTTP namespace', value: 'httpNamespace', submitLabel: 'Create HTTP namespace'},
                    {label: 'Public DNS namespace', value: 'publicDnsNamespace', submitLabel: 'Create public DNS namespace'},
                    {label: 'Private DNS namespace', value: 'privateDnsNamespace', submitLabel: 'Create private DNS namespace'},
                    {label: 'Service', value: 'service', submitLabel: 'Create service'},
                ],
            },
            {
                name: 'namespaceName',
                label: 'Namespace name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', notEquals: 'service'},
                visibleWhen: {field: 'resourceType', notEquals: 'service'},
                description: 'Printable characters with no spaces. A DNS namespace name has at most 253 characters, and a public one is a domain name such as example.com.',
                validation: {
                    pattern: AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_PATTERN,
                    maxLength: 1024,
                    message: AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_MESSAGE,
                },
            },
            {
                name: 'vpc',
                label: 'VPC id',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'privateDnsNamespace'},
                visibleWhen: {field: 'resourceType', equals: 'privateDnsNamespace'},
                description: 'The VPC the private hosted zone is associated with, such as vpc-0123456789abcdef0.',
                validation: {maxLength: AWS_CLOUD_MAP_VPC_MAX_LENGTH},
            },
            {
                name: 'serviceName',
                label: 'Service name',
                type: 'text',
                required: false,
                requiredWhen: {field: 'resourceType', equals: 'service'},
                visibleWhen: {field: 'resourceType', equals: 'service'},
                description: AWS_CLOUD_MAP_SERVICE_NAME_MESSAGE,
                validation: {
                    pattern: AWS_CLOUD_MAP_SERVICE_NAME_PATTERN,
                    maxLength: 127,
                    message: AWS_CLOUD_MAP_SERVICE_NAME_MESSAGE,
                },
            },
            {
                name: 'namespaceId',
                label: 'Namespace',
                type: 'select',
                required: false,
                optionsFrom: 'namespace',
                requiredWhen: {field: 'resourceType', equals: 'service'},
                visibleWhen: {field: 'resourceType', equals: 'service'},
            },
            {
                name: 'description',
                label: 'Description',
                type: 'text',
                required: false,
                validation: {maxLength: AWS_CLOUD_MAP_DESCRIPTION_MAX_LENGTH},
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions},
        filters: [
            {name: 'search', label: 'Search', type: 'text', required: false},
            {name: 'kind', label: 'Resource type', type: 'select', required: false, options: [
                {value: 'namespace', label: 'Namespaces'},
                {value: 'service', label: 'Services'},
            ]},
        ],
        columns,
    }
}

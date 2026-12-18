import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

const zoneColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name', format: 'code'},
    {name: 'id', label: 'Zone ID', format: 'code'},
    {name: 'zoneType', label: 'Type', path: 'metadata.zoneType', format: 'badge'},
    {name: 'recordCount', label: 'Records', path: 'metadata.recordCount', emptyText: '—'},
    {name: 'comment', label: 'Comment', path: 'metadata.comment', emptyText: '—'},
]

const dnsFilters: FieldSchema[] = [{name: 'search', label: 'Search', type: 'text', required: false}]

/** A domain name, optionally with the trailing root dot Route 53 itself returns. */
export const ROUTE53_ZONE_NAME_PATTERN = '^[A-Za-z0-9]([A-Za-z0-9.\\-]*[A-Za-z0-9])?\\.?$'
/** An OCI zone name: dot separated labels of up to 63 letters, digits, underscores or inner hyphens, with an optional trailing dot. */
export const OCI_DNS_ZONE_NAME_PATTERN =
    '^(?:[A-Za-z0-9_](?:[A-Za-z0-9_\\-]{0,61}[A-Za-z0-9_])?\\.)*[A-Za-z0-9_](?:[A-Za-z0-9_\\-]{0,61}[A-Za-z0-9_])?\\.?$'
export const ROUTE53_ZONE_NAME_MAX_LENGTH = 253
export const ROUTE53_COMMENT_MAX_LENGTH = 256
export const ROUTE53_VPC_ID_PATTERN = '^vpc-[A-Za-z0-9]+$'
export const ROUTE53_VPC_REGION_PATTERN = '^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$'

export function awsDnsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'dns',
        displayName: 'Route 53 Hosted Zones',
        fields: [
            {
                name: 'name',
                label: 'Domain name',
                type: 'text',
                required: true,
                span: true,
                group: 'Required',
                description:
                    'e.g. example.com. A zone without a VPC is public: Floci only stores its records and nothing answers queries for it locally.',
                validation: {
                    pattern: ROUTE53_ZONE_NAME_PATTERN,
                    minLength: 1,
                    maxLength: ROUTE53_ZONE_NAME_MAX_LENGTH,
                    message: 'Use a domain name such as example.com.',
                },
            },
            {
                name: 'comment',
                label: 'Comment',
                type: 'text',
                required: false,
                validation: {maxLength: ROUTE53_COMMENT_MAX_LENGTH},
            },
            {
                name: 'vpcId',
                label: 'VPC ID',
                type: 'text',
                required: false,
                group: 'Private zone',
                description:
                    'Set a VPC ID and region to create a private zone. Only private zones are answered locally, by the Floci embedded resolver, and only for containers it manages.',
                validation: {pattern: ROUTE53_VPC_ID_PATTERN, message: 'Use a VPC ID such as vpc-0123456789abcdef0.'},
            },
            {
                name: 'vpcRegion',
                label: 'VPC Region',
                type: 'text',
                required: false,
                group: 'Private zone',
                validation: {pattern: ROUTE53_VPC_REGION_PATTERN, message: 'Use a region such as us-east-1.'},
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List hosted zones', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {
                    name: 'create',
                    label: 'Create hosted zone',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
            ],
            // A hosted zone holds one fixed collection, its record sets.
            collectionActions: [
                {
                    name: 'list',
                    label: 'List zone collections',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
            ],
            itemActions: [
                {name: 'list', label: 'List record sets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'put', label: 'Upsert record set', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete record set', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: dnsFilters,
        columns: zoneColumns,
    }
}

/** A Cloud DNS managed zone name: lowercase letters, digits and hyphens, starting with a letter. */
export const GCP_DNS_ZONE_NAME_PATTERN = '^[a-z](?:[a-z0-9\\-]{0,61}[a-z0-9])?$'
/** A DNS name of labels up to 63 letters, digits or inner hyphens, with or without the trailing dot Cloud DNS requires (the adapter adds it). */
export const GCP_DNS_NAME_PATTERN =
    '^(?:[A-Za-z0-9](?:[A-Za-z0-9\\-]{0,61}[A-Za-z0-9])?\\.)*[A-Za-z0-9](?:[A-Za-z0-9\\-]{0,61}[A-Za-z0-9])?\\.?$'

export function gcpDnsSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'dns',
        displayName: 'Cloud DNS managed zones',
        resourceName: 'managed zones',
        fields: [
            {
                name: 'name',
                label: 'Zone name',
                type: 'text',
                required: true,
                description: '1-63 lowercase letters, digits or hyphens, starting with a letter.',
                validation: {
                    pattern: GCP_DNS_ZONE_NAME_PATTERN,
                    maxLength: 63,
                    message: 'Use 1-63 lowercase letters, digits or hyphens, starting with a letter.',
                },
            },
            {
                name: 'dnsName',
                label: 'DNS name',
                type: 'text',
                required: true,
                description: 'e.g. example.com. Floci-GCP stores the records and answers no DNS queries.',
                validation: {
                    pattern: GCP_DNS_NAME_PATTERN,
                    maxLength: 253,
                    message: 'Use a DNS name such as example.com.',
                },
            },
            {name: 'description', label: 'Description', type: 'text', required: false, validation: {maxLength: 1024}},
            {
                name: 'visibility',
                label: 'Visibility',
                type: 'select',
                required: false,
                defaultValue: 'public',
                options: [
                    {value: 'public', label: 'Public'},
                    {value: 'private', label: 'Private'},
                ],
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List managed zones', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create managed zone', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: dnsFilters,
        columns: [
            {name: 'name', label: 'Zone name'},
            {name: 'dnsName', label: 'DNS name', path: 'metadata.dnsName', format: 'code'},
            {name: 'visibility', label: 'Visibility', path: 'metadata.visibility', format: 'badge'},
            {name: 'description', label: 'Description', path: 'metadata.description', emptyText: '-'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
        ],
    }
}

export function ociDnsSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'dns',
        displayName: 'OCI DNS zones',
        resourceName: 'zones',
        fields: [
            {
                name: 'name',
                label: 'Zone name',
                type: 'text',
                required: true,
                span: true,
                description: 'e.g. example.com. Created as a global primary zone, with its SOA and NS records.',
                validation: {
                    pattern: OCI_DNS_ZONE_NAME_PATTERN,
                    maxLength: ROUTE53_ZONE_NAME_MAX_LENGTH,
                    message: 'Use a domain name such as example.com.',
                },
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List zones', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create zone', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: dnsFilters,
        columns: [
            {name: 'name', label: 'Zone name', format: 'code'},
            {name: 'scope', label: 'Scope', path: 'metadata.scope', format: 'badge'},
            {name: 'zoneType', label: 'Type', path: 'metadata.zoneType'},
            {name: 'serial', label: 'Serial', path: 'metadata.serial'},
            {name: 'status', label: 'State', format: 'badge'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
        ],
    }
}

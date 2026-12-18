import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

const loadBalancerColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'lbType', label: 'Type', path: 'metadata.lbType'},
    {name: 'scheme', label: 'Scheme', path: 'metadata.scheme'},
    {name: 'dnsName', label: 'DNS Name', path: 'metadata.dnsName', format: 'code', emptyText: '—'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const loadBalancerFilters: FieldSchema[] = [{name: 'search', label: 'Search', type: 'text', required: false}]

export const ELB_TYPES = ['application', 'network'] as const
export const ELB_SCHEMES = ['internet-facing', 'internal'] as const

/** ELBv2 names: up to 32 chars, alphanumerics and hyphens, no leading/trailing hyphen. */
export const ELB_NAME_PATTERN = '^[a-zA-Z0-9]([a-zA-Z0-9\\-]{0,30}[a-zA-Z0-9])?$'

export function awsLoadBalancingSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'loadbalancing',
        displayName: 'AWS Elastic Load Balancing',
        resourceName: 'load balancers',
        fields: [
            {
                name: 'name',
                label: 'Load balancer name',
                type: 'text',
                required: true,
                group: 'Required',
                validation: {
                    pattern: ELB_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 32,
                    message: 'Up to 32 characters: letters, digits and hyphens, not starting or ending with a hyphen.',
                },
            },
            {
                name: 'subnets',
                label: 'Subnet IDs',
                type: 'text',
                required: true,
                span: true,
                group: 'Required',
                // Follows the compute schema, which takes security group ids the
                // same way rather than pushing create into a bespoke panel.
                description:
                    'Subnet IDs, comma separated, e.g. subnet-aaa, subnet-bbb. The runtime validates the required count and availability zones for the load balancer type, region and configured overrides.',
            },
            {
                name: 'type',
                label: 'Type',
                type: 'select',
                required: false,
                description: 'Defaults to application.',
                options: ELB_TYPES.map((value) => ({label: value, value})),
            },
            {
                name: 'scheme',
                label: 'Scheme',
                type: 'select',
                required: false,
                description: 'Defaults to internet-facing.',
                options: ELB_SCHEMES.map((value) => ({label: value, value})),
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List load balancers', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {
                    name: 'create',
                    label: 'Create load balancer',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {name: 'delete', label: 'Delete', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: loadBalancerFilters,
        columns: loadBalancerColumns,
    }
}

export const OCI_LB_SHAPES = ['flexible', '10Mbps-Micro', '10Mbps', '100Mbps', '400Mbps', '8000Mbps'] as const

export function ociLoadBalancingSchema(): ServiceSchema {
    return {
        cloud: 'oci',
        service: 'loadbalancing',
        displayName: 'OCI Load Balancer',
        resourceName: 'load balancers',
        fields: [
            {
                name: 'name',
                label: 'Load balancer name',
                type: 'text',
                required: true,
                validation: {minLength: 1, maxLength: 255, message: 'Use a name of up to 255 characters.'},
            },
            {
                name: 'subnetId',
                label: 'Subnet OCID',
                type: 'text',
                required: true,
                span: true,
                description: 'A subnet from Virtual Cloud Networks, such as ocid1.subnet.oc1...',
                validation: {pattern: '^ocid1\\.subnet\\.\\S+$', message: 'Use a subnet OCID.'},
            },
            {
                name: 'shapeName',
                label: 'Shape',
                type: 'select',
                required: false,
                defaultValue: 'flexible',
                options: OCI_LB_SHAPES.map((shape) => ({value: shape, label: shape})),
            },
            {
                name: 'maximumBandwidthInMbps',
                label: 'Maximum bandwidth (Mbps)',
                type: 'text',
                required: false,
                defaultValue: '100',
                visibleWhen: {field: 'shapeName', equals: 'flexible'},
                description: '10 to 8000. The minimum is 10 Mbps.',
                validation: {pattern: '^(?:[1-9][0-9]{1,2}|[1-7][0-9]{3}|8000)$', message: 'Use a whole number from 10 to 8000.'},
            },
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
                {name: 'list', label: 'List load balancers', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create load balancer', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect load balancer', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete load balancer', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: loadBalancerFilters,
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'status', label: 'State', format: 'badge'},
            {name: 'shape', label: 'Shape', path: 'metadata.shapeName'},
            {name: 'ipAddress', label: 'IP address', path: 'metadata.ipAddress', format: 'code', emptyText: '-'},
            {name: 'visibility', label: 'Visibility', path: 'metadata.visibility'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
        ],
    }
}

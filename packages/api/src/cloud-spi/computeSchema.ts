import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

const computeColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Type'},
    {name: 'status', label: 'State'},
    {name: 'region', label: 'AZ'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const computeFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

const computeFields: FieldSchema[] = [
    // ── Required ──────────────────────────────────────────────────────
    {
        name: 'name',
        label: 'Instance name',
        type: 'text',
        required: true,
        span: true,
        group: 'Required',
        validation: {minLength: 1, maxLength: 255, message: 'Provide a name for the instance.'},
    },
    {
        name: 'imageId',
        label: 'AMI ID',
        type: 'text',
        required: true,
        description: 'e.g. ami-0abcdef1234567890',
        validation: {
            pattern: '^ami-[0-9a-f]{8,17}$',
            message: 'Must be a valid AMI ID (ami-xxxxxxxxx).',
        },
    },
    {
        name: 'instanceType',
        label: 'Instance type',
        type: 'select',
        required: true,
        options: [
            {label: 't2.micro',   value: 't2.micro'},
            {label: 't2.small',   value: 't2.small'},
            {label: 't2.medium',  value: 't2.medium'},
            {label: 't3.micro',   value: 't3.micro'},
            {label: 't3.small',   value: 't3.small'},
            {label: 't3.medium',  value: 't3.medium'},
            {label: 't3.large',   value: 't3.large'},
            {label: 't3.xlarge',  value: 't3.xlarge'},
            {label: 'm5.large',   value: 'm5.large'},
            {label: 'm5.xlarge',  value: 'm5.xlarge'},
            {label: 'c5.large',   value: 'c5.large'},
            {label: 'c5.xlarge',  value: 'c5.xlarge'},
        ],
    },
    // ── Networking (optional) ─────────────────────────────────────────
    {
        name: 'keyName',
        label: 'Key pair',
        type: 'text',
        required: false,
        group: 'Networking — optional',
        description: 'Name of an existing EC2 key pair.',
    },
    {
        name: 'subnetId',
        label: 'Subnet ID',
        type: 'text',
        required: false,
        description: 'e.g. subnet-0abcdef1234567890',
    },
    {
        name: 'securityGroupIds',
        label: 'Security group IDs',
        type: 'text',
        required: false,
        span: true,
        description: 'One or more SG IDs separated by commas — e.g. sg-111, sg-222',
    },
]

/**
 * Azure VM images, keyed by the label offered in the create form.
 *
 * The ARM API wants a four-part `imageReference`; asking a user for four fields to
 * launch a VM is worse than a short list of known-good images. Shared with the
 * adapter so the form and the request cannot drift.
 */
export const AZURE_VM_IMAGES = {
    'Ubuntu 20.04 LTS': {publisher: 'Canonical', offer: 'UbuntuServer', sku: '20.04-LTS', version: 'latest'},
    'Ubuntu 22.04 LTS': {
        publisher: 'Canonical',
        offer: '0001-com-ubuntu-server-jammy',
        sku: '22_04-lts',
        version: 'latest',
    },
    'Debian 11': {publisher: 'Debian', offer: 'debian-11', sku: '11', version: 'latest'},
    'Windows Server 2022': {
        publisher: 'MicrosoftWindowsServer',
        offer: 'WindowsServer',
        sku: '2022-datacenter',
        version: 'latest',
    },
} as const

export const AZURE_VM_SIZES = [
    'Standard_B1s',
    'Standard_B2s',
    'Standard_D2s_v3',
    'Standard_D4s_v3',
    'Standard_F2s_v2',
] as const

export const AZURE_LOCATIONS = ['eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope'] as const

/** Azure VM names: 1-64 chars, letters, digits, hyphens, underscores and periods. */
export const AZURE_VM_NAME_PATTERN = '^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$'

export function azureComputeSchema(): ServiceSchema {
    return {
        cloud: 'azure',
        service: 'compute',
        displayName: 'Azure Virtual Machines',
        resourceName: 'VMs',
        fields: [
            {
                name: 'name',
                label: 'VM Name',
                type: 'text',
                required: true,
                span: true,
                group: 'Required',
                validation: {
                    pattern: AZURE_VM_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 64,
                    message: 'Start with a letter or digit; letters, digits, hyphens, underscores and periods only.',
                },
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
                name: 'vmSize',
                label: 'VM Size',
                type: 'select',
                required: true,
                options: AZURE_VM_SIZES.map((value) => ({label: value, value})),
            },
            {
                name: 'image',
                label: 'Image',
                type: 'select',
                required: true,
                options: Object.keys(AZURE_VM_IMAGES).map((value) => ({label: value, value})),
            },
            {
                name: 'location',
                label: 'Location',
                type: 'select',
                required: false,
                group: 'Optional',
                description: "The VM's own location. Defaults to the emulator's location, eastus unless it sets another.",
                options: AZURE_LOCATIONS.map((value) => ({label: value, value})),
            },
            {
                name: 'adminUsername',
                label: 'Admin username',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Defaults to azureuser.',
            },
        ],
        actions: ['list', 'inspect', 'create', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create VM', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete VM', enabled: true, status: 'available', runtimeRequired: true},
                // Verified against floci-az, where powerOff/start/restart really change power state.
                {
                    name: 'start',
                    label: 'Start',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {
                    name: 'stop',
                    label: 'Stop',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {
                    name: 'reboot',
                    label: 'Restart',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
            ],
        },
        filters: computeFilters,
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'status', label: 'Power state'},
            {name: 'instanceClass', label: 'Size'},
            {name: 'region', label: 'Location'},
            {name: 'resourceGroup', label: 'Resource Group', path: 'metadata.resourceGroup'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
        ],
    }
}

export function awsComputeSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'compute',
        displayName: 'Compute',
        fields: computeFields,
        actions: ['list', 'inspect', 'create', 'delete'],
        filters: computeFilters,
        columns: computeColumns,
        capabilities: {
            resourceActions: [
                {name: 'list',    label: 'List',            enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect',         enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create',  label: 'Launch instance', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete',  label: 'Terminate',       enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
    }
}

/**
 * Floci-GCP's Compute Engine catalog is a small deterministic fixture: regions
 * default to us-central1 and europe-west1, each with zones a, b and c. Shared
 * with the adapter so the form and the request cannot drift.
 */
export const GCP_COMPUTE_ZONES = [
    'us-central1-a',
    'us-central1-b',
    'us-central1-c',
    'europe-west1-a',
    'europe-west1-b',
    'europe-west1-c',
] as const

export const GCP_MACHINE_TYPES = [
    'e2-standard-2',
    'n2-standard-4',
    'n2-standard-8',
    'c3-standard-4',
    'g2-standard-4',
] as const

/** Compute Engine resource names: RFC1035, 1-63 chars. */
export const GCP_INSTANCE_NAME_PATTERN = '^[a-z]([\\-a-z0-9]{0,61}[a-z0-9])?$'

const gcpComputeColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'type', label: 'Kind', format: 'badge'},
    {name: 'status', label: 'Status', format: 'badge'},
    {name: 'instanceClass', label: 'Machine type'},
    {name: 'region', label: 'Zone'},
    {name: 'internalIp', label: 'Internal IP', path: 'metadata.internalIp', format: 'code'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

export function gcpComputeSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'compute',
        displayName: 'Google Compute Engine',
        fields: [
            {
                name: 'name',
                label: 'Instance name',
                type: 'text',
                required: true,
                span: true,
                group: 'Required',
                description: 'Lowercase letters, numbers and hyphens; must start with a letter.',
                validation: {
                    pattern: GCP_INSTANCE_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 63,
                    message: 'Use 1-63 lowercase letters, numbers or hyphens, starting with a letter.',
                },
            },
            {
                name: 'zone',
                label: 'Zone',
                type: 'select',
                required: true,
                group: 'Required',
                options: GCP_COMPUTE_ZONES.map((value) => ({label: value, value})),
            },
            {
                name: 'machineType',
                label: 'Machine type',
                type: 'select',
                required: true,
                options: GCP_MACHINE_TYPES.map((value) => ({label: value, value})),
            },
            {
                name: 'network',
                label: 'VPC Network',
                type: 'text',
                required: false,
                group: 'Networking',
                description: 'Defaults to the default network, which is created with the region\'s default subnet if missing.',
            },
            {
                name: 'subnetwork',
                label: 'Subnetwork',
                type: 'text',
                required: false,
                description: 'Subnetwork in the zone\'s region. Required for any network other than default; if only this is set, its network is used.',
            },
            {
                name: 'diskSizeGb',
                label: 'Boot Disk Size (GB)',
                type: 'text',
                required: false,
                group: 'Optional',
                description: 'Defaults to 10. The runtime has no public image catalog, so the boot disk is empty.',
            },
        ],
        actions: ['list', 'inspect', 'create', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create instance', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete instance', enabled: true, status: 'available', runtimeRequired: true},
                {
                    name: 'start',
                    label: 'Start',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {
                    name: 'stop',
                    label: 'Stop',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
                {
                    name: 'reboot',
                    label: 'Reset',
                    enabled: true,
                    status: 'available',
                    runtimeRequired: true,
                },
            ],
        },
        filters: computeFilters,
        columns: gcpComputeColumns,
        notice: 'Floci-GCP emulates the Compute Engine control plane: instances are records and run no guest operating system. Disks are listed and inspected only.',
    }
}

export function ociComputeSchema(): ServiceSchema {
    return {
        cloud: 'oci', service: 'compute', displayName: 'Compute', resourceName: 'instances',
        fields: [
            {name: 'name', label: 'Name', type: 'text', required: true},
            {name: 'shape', label: 'Shape', type: 'text', required: true, defaultValue: 'VM.Standard.E4.Flex'},
            {name: 'imageId', label: 'Image OCID', type: 'text', required: true},
            {name: 'subnetId', label: 'Subnet OCID', type: 'text', required: true},
            {name: 'availabilityDomain', label: 'Availability domain', type: 'text', required: false, description: 'Leave empty to use the first availability domain returned by the runtime.'},
            {name: 'ocpus', label: 'OCPUs', type: 'text', required: false, description: 'Leave empty to use the selected shape default.'},
            {name: 'memoryInGBs', label: 'Memory (GB)', type: 'text', required: false, description: 'Leave empty to use the selected shape default.'},
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: [
            {name: 'list', label: 'List instances', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'create', label: 'Launch instance', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'inspect', label: 'Inspect instance', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'delete', label: 'Terminate instance', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'start', label: 'Start', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'stop', label: 'Stop', enabled: true, status: 'available', runtimeRequired: true},
            {name: 'reboot', label: 'Restart', enabled: true, status: 'available', runtimeRequired: true},
        ]},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [{name: 'name', label: 'Instance'}, {name: 'instanceClass', label: 'Shape'}, {name: 'status', label: 'State'}, {name: 'availabilityDomain', label: 'Availability domain', path: 'metadata.availabilityDomain'}],
    }
}

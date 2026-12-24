import type {FieldSchema, ServiceSchema, TableColumnSchema} from './types'

export const AUTO_SCALING_MAX_CAPACITY = 2_147_483_647

/**
 * Shared validation rules for Auto Scaling group fields used by both create and update forms.
 */
export const autoScalingValidations = {
    groupName: {
        minLength: 1,
        maxLength: 255,
        message: 'Use 1 to 255 characters.',
    },
    capacity: {
        pattern:
            '^(0|[1-9]\\d{0,8}|1\\d{9}|20\\d{8}|21[0-3]\\d{7}|214[0-6]\\d{6}|2147[0-3]\\d{5}|21474[0-7]\\d{4}|214748[0-2]\\d{3}|2147483[0-5]\\d{2}|21474836[0-3]\\d|214748364[0-7])$',
        message: `Use a whole number between 0 and ${AUTO_SCALING_MAX_CAPACITY}.`,
    },
} as const satisfies Record<string, NonNullable<FieldSchema['validation']>>

const autoScalingColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'desiredCapacity', label: 'Desired', path: 'metadata.desiredCapacity'},
    {name: 'minSize', label: 'Min', path: 'metadata.minSize'},
    {name: 'maxSize', label: 'Max', path: 'metadata.maxSize'},
    {name: 'instanceCount', label: 'Instances', path: 'metadata.instanceCount'},
    {name: 'launchSource', label: 'Launch source', path: 'metadata.launchSource', emptyText: '-'},
    {name: 'availabilityZones', label: 'Zones', path: 'metadata.availabilityZones', format: 'list', emptyText: '-'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const autoScalingFilters: FieldSchema[] = [
    {name: 'search', label: 'Search', type: 'text', required: false},
]

/**
 * EC2 Auto Scaling groups in the Cloud Explorer.
 *
 * Covers list, inspect (with scaling activities and policies), create, capacity
 * updates and delete. Other group settings, tag editing and launch configuration
 * management are left to follow-up changes so each slice stays small.
 */
export function awsAutoScalingSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'autoscaling',
        displayName: 'EC2 Auto Scaling',
        resourceName: 'auto scaling groups',
        fields: [
            {
                name: 'autoScalingGroupName',
                label: 'Group name',
                type: 'text',
                required: true,
                group: 'Required',
                description: 'Unique name for the Auto Scaling group (1 to 255 characters).',
                validation: autoScalingValidations.groupName,
            },
            {
                name: 'minSize',
                label: 'Minimum size',
                type: 'text',
                required: true,
                group: 'Required',
                defaultValue: '1',
                description: 'Minimum number of instances the group maintains.',
                validation: autoScalingValidations.capacity,
            },
            {
                name: 'maxSize',
                label: 'Maximum size',
                type: 'text',
                required: true,
                group: 'Required',
                defaultValue: '1',
                description: 'Maximum number of instances the group can scale up to.',
                validation: autoScalingValidations.capacity,
            },
            {
                name: 'launchConfigurationName',
                label: 'Launch configuration',
                type: 'text',
                required: false,
                group: 'Launch source (provide one)',
                description: 'Name of an existing launch configuration.',
            },
            {
                name: 'launchTemplateId',
                label: 'Launch template ID',
                type: 'text',
                required: false,
                group: 'Launch source (provide one)',
                description: 'EC2 launch template ID, e.g. lt-0123456789abcdef0.',
            },
            {
                name: 'launchTemplateName',
                label: 'Launch template name',
                type: 'text',
                required: false,
                group: 'Launch source (provide one)',
                description: 'EC2 launch template name (alternative to template ID).',
            },
            {
                name: 'launchTemplateVersion',
                label: 'Launch template version',
                type: 'text',
                required: false,
                group: 'Launch source (provide one)',
                description: 'Template version number, $Latest, or $Default.',
            },
            {
                name: 'instanceId',
                label: 'Instance ID',
                type: 'text',
                required: false,
                group: 'Launch source (provide one)',
                description: 'Existing EC2 instance ID to derive attributes from.',
            },
            {
                name: 'desiredCapacity',
                label: 'Desired capacity',
                type: 'text',
                required: false,
                group: 'Placement and capacity',
                description: 'Initial target capacity between minimum and maximum size.',
                validation: autoScalingValidations.capacity,
            },
            {
                name: 'availabilityZones',
                label: 'Availability zones',
                type: 'text',
                required: false,
                group: 'Placement and capacity',
                description: 'Comma-separated zones, e.g. us-east-1a, us-east-1b.',
            },
            {
                name: 'vpcZoneIdentifier',
                label: 'VPC subnet IDs',
                type: 'text',
                required: false,
                span: true,
                group: 'Placement and capacity',
                description: 'Comma-separated subnet IDs, e.g. subnet-aaa, subnet-bbb.',
            },
        ],
        updateFields: [
            {
                name: 'minSize',
                label: 'Minimum size',
                type: 'text',
                required: false,
                group: 'Capacity',
                valuePath: 'metadata.minSize',
                description: 'Minimum number of instances the group maintains.',
                validation: autoScalingValidations.capacity,
            },
            {
                name: 'maxSize',
                label: 'Maximum size',
                type: 'text',
                required: false,
                group: 'Capacity',
                valuePath: 'metadata.maxSize',
                description: 'Maximum number of instances the group can scale up to.',
                validation: autoScalingValidations.capacity,
            },
            {
                name: 'desiredCapacity',
                label: 'Desired capacity',
                type: 'text',
                required: false,
                group: 'Capacity',
                valuePath: 'metadata.desiredCapacity',
                description: 'Target capacity between minimum and maximum size.',
                validation: autoScalingValidations.capacity,
            },
        ],
        actions: ['list', 'create', 'update', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List groups', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create group', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'update', label: 'Update group', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect group', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete group', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: autoScalingFilters,
        columns: autoScalingColumns,
    }
}

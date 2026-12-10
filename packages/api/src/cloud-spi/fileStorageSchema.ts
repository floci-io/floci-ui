import type {ServiceSchema, TableColumnSchema} from './types'

export const AWS_EFS_PERFORMANCE_MODES = ['generalPurpose', 'maxIO'] as const
/** Provisioned throughput needs a rate the form does not ask for, so it is not offered. */
export const AWS_EFS_THROUGHPUT_MODES = ['bursting', 'elastic'] as const

const awsEfsColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'id', label: 'File system id', format: 'code'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'size', label: 'Size', path: 'metadata.sizeBytes', format: 'bytes'},
    {name: 'performanceMode', label: 'Performance mode', path: 'metadata.performanceMode'},
    {name: 'throughputMode', label: 'Throughput', path: 'metadata.throughputMode'},
    {name: 'mountTargets', label: 'Mount targets', path: 'metadata.mountTargetCount'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

/**
 * Mount targets and access points are read in the inspector. Creating them,
 * policies and lifecycle settings are not offered in this first slice.
 */
export function awsEfsSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'filestorage',
        displayName: 'EFS',
        resourceName: 'file systems',
        fields: [
            {
                name: 'name',
                label: 'Name',
                type: 'text',
                required: false,
                description: 'Saved as the Name tag. Up to 256 characters.',
                validation: {maxLength: 256},
            },
            {
                name: 'performanceMode',
                label: 'Performance mode',
                type: 'select',
                required: false,
                defaultValue: 'generalPurpose',
                options: [
                    {label: 'General purpose', value: 'generalPurpose'},
                    {label: 'Max I/O', value: 'maxIO'},
                ],
            },
            {
                name: 'throughputMode',
                label: 'Throughput mode',
                type: 'select',
                required: false,
                defaultValue: 'bursting',
                options: [
                    {label: 'Bursting', value: 'bursting'},
                    {label: 'Elastic', value: 'elastic'},
                ],
            },
            {
                name: 'encrypted',
                label: 'Encryption at rest',
                type: 'select',
                required: false,
                defaultValue: 'false',
                options: [
                    {label: 'Off', value: 'false'},
                    {label: 'On', value: 'true'},
                ],
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {
            resourceActions: [
                {name: 'list', label: 'List file systems', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'create', label: 'Create file system', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect file system', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'delete', label: 'Delete file system', enabled: true, status: 'available', runtimeRequired: true},
            ],
        },
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsEfsColumns,
    }
}

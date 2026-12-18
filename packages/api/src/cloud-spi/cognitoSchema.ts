import type {CapabilitySchema, ResourceActionName, ServiceSchema} from './types'

export const COGNITO_POOL_NAME_PATTERN = '^[A-Za-z0-9_+=,.@ \\-]{1,128}$'
export const COGNITO_POOL_NAME_MESSAGE =
    'Use a valid user pool name: 1-128 letters, numbers, spaces, and +=,.@_- characters.'

const resourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List user pools', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create user pool', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete user pool', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect user pool', enabled: true, status: 'available', runtimeRequired: true},
]

export function awsCognitoSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'cognito',
        displayName: 'Amazon Cognito user pools',
        resourceName: 'user pools',
        fields: [
            {
                name: 'poolName',
                label: 'User pool name',
                type: 'text',
                required: true,
                description: 'A friendly name for the Cognito user pool.',
                validation: {
                    pattern: COGNITO_POOL_NAME_PATTERN,
                    minLength: 1,
                    maxLength: 128,
                    message: COGNITO_POOL_NAME_MESSAGE,
                },
            },
        ],
        actions: ['list', 'create', 'delete', 'inspect'],
        capabilities: {resourceActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: [
            {name: 'name', label: 'Name'},
            {name: 'status', label: 'Status', format: 'badge'},
            {name: 'id', label: 'Pool ID', format: 'code'},
            {name: 'createdAt', label: 'Created', format: 'datetime'},
            {
                name: 'lastModifiedAt',
                label: 'Last modified',
                path: 'metadata.lastModifiedAt',
                format: 'datetime',
            },
        ],
    }
}

export const GCP_IDENTITY_EMAIL_PATTERN = '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$'

const gcpIdentityPlatformActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List users', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Add user', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'update', label: 'Enable or disable user', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete user', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect user', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * Users are added with an email and a password, like the Firebase console's
 * Add user. The password is sent once and never returned: password hashes and
 * salts are never part of a resource.
 */
export function gcpIdentityPlatformSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'cognito',
        displayName: 'Identity Platform',
        resourceName: 'users',
        fields: [
            {
                name: 'email',
                label: 'Email',
                type: 'text',
                required: true,
                description: 'The address the user signs in with. It must not belong to another user.',
                validation: {
                    pattern: GCP_IDENTITY_EMAIL_PATTERN,
                    maxLength: 254,
                    message: 'Use a valid email address, such as user@example.com.',
                },
            },
            {
                name: 'password',
                label: 'Password',
                type: 'password',
                required: true,
                description: 'At least 6 characters. It is sent once and never shown again.',
                validation: {minLength: 6, maxLength: 4096, message: 'Use a password of at least 6 characters.'},
            },
            {
                name: 'displayName',
                label: 'Display name',
                type: 'text',
                required: false,
            },
            {
                name: 'emailVerified',
                label: 'Email verified',
                type: 'select',
                required: false,
                defaultValue: 'false',
                options: [
                    {label: 'No', value: 'false'},
                    {label: 'Yes', value: 'true'},
                ],
            },
        ],
        actions: ['list', 'create', 'update', 'delete', 'inspect'],
        capabilities: {resourceActions: gcpIdentityPlatformActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        updateFields: [
            {
                name: 'state',
                label: 'Account state',
                type: 'select',
                required: true,
                valuePath: 'metadata.state',
                description: 'A disabled user can no longer sign in.',
                options: [
                    {label: 'Enabled', value: 'enabled'},
                    {label: 'Disabled', value: 'disabled'},
                ],
            },
        ],
        columns: [
            {name: 'name', label: 'User'},
            {name: 'email', label: 'Email', path: 'metadata.email', emptyText: '-'},
            {name: 'providers', label: 'Providers', path: 'metadata.providers', format: 'list', emptyText: '-'},
            {name: 'status', label: 'State', format: 'badge'},
            {name: 'lastLoginAt', label: 'Last Sign-in', path: 'metadata.lastLoginAt', format: 'relative', emptyText: '-'},
            {name: 'createdAt', label: 'Created', format: 'relative'},
        ],
    }
}

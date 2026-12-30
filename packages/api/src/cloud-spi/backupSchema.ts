import type {CapabilitySchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

/** Backup vault names: 2-50 letters, numbers, hyphens or underscores, as CreateBackupVault documents. */
export const AWS_BACKUP_VAULT_NAME_PATTERN = '^[A-Za-z0-9_\\-]{2,50}$'
export const AWS_BACKUP_VAULT_NAME_MESSAGE = 'Use 2-50 letters, numbers, hyphens, or underscores.'

/**
 * Vaults and backup plans share one table, told apart by `Kind`. A vault's
 * recovery point count and lock flag sit in the vault columns; a plan's
 * version sits in its own column.
 */
const awsBackupColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'kind', label: 'Kind', path: 'type', format: 'badge'},
    {name: 'status', label: 'State', format: 'badge'},
    {name: 'recoveryPoints', label: 'Recovery points', path: 'metadata.numberOfRecoveryPoints'},
    {name: 'locked', label: 'Locked', path: 'metadata.locked', format: 'boolean'},
    {name: 'versionId', label: 'Plan version', path: 'metadata.versionId'},
    {name: 'createdAt', label: 'Created', format: 'datetime'},
]

const awsBackupActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List vaults and plans', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create vault', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect vault or plan', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete vault or plan', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * AWS Backup through Floci core, which serves the backup REST-JSON API. The
 * console creates and deletes empty vaults, lists and inspects backup plans and
 * deletes a plan with no resource selections. Inspect reads a vault's lock
 * state and access policy, and a plan's rules. Recovery points, selections,
 * jobs, notifications and vault lock changes are not offered.
 */
export function awsBackupSchema(): ServiceSchema {
    return {
        cloud: 'aws',
        service: 'backup',
        displayName: 'Backup',
        fields: [
            {
                name: 'backupVaultName',
                label: 'Vault name',
                type: 'text',
                required: true,
                description: AWS_BACKUP_VAULT_NAME_MESSAGE,
                validation: {
                    minLength: 2,
                    maxLength: 50,
                    pattern: AWS_BACKUP_VAULT_NAME_PATTERN,
                    message: AWS_BACKUP_VAULT_NAME_MESSAGE,
                },
            },
        ],
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: awsBackupActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: awsBackupColumns,
    }
}

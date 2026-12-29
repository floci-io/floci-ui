import {describe, expect, test} from 'bun:test'
import {
    CreateBackupVaultCommand,
    DeleteBackupPlanCommand,
    DeleteBackupVaultCommand,
    DescribeBackupVaultCommand,
    GetBackupPlanCommand,
    GetBackupVaultAccessPolicyCommand,
    ListBackupPlansCommand,
    ListBackupVaultsCommand,
    type BackupClient,
} from '@aws-sdk/client-backup'
import {AwsBackupAdapter} from './AwsBackupAdapter'
import {ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsBackupAdapter({send} as unknown as BackupClient)
}

function notFound(message = 'gone') {
    return Object.assign(new Error(message), {name: 'ResourceNotFoundException', $metadata: {httpStatusCode: 400}})
}

const VAULT_ARN = 'arn:aws:backup:us-east-1:000000000000:backup-vault:my-vault'
const PLAN_ID = '8f81f553-3a74-4a3f-b93d-b3360dc80c50'
const PLAN_ARN = `arn:aws:backup:us-east-1:000000000000:backup-plan:${PLAN_ID}`

const VAULT = {
    BackupVaultArn: VAULT_ARN,
    BackupVaultName: 'my-vault',
    VaultType: 'BACKUP_VAULT',
    VaultState: 'AVAILABLE',
    CreationDate: new Date('2026-12-01T00:00:00Z'),
    NumberOfRecoveryPoints: 0,
    Locked: false,
}

const PLAN = {
    BackupPlanArn: PLAN_ARN,
    BackupPlanId: PLAN_ID,
    BackupPlanName: 'daily-backup',
    VersionId: 'v1',
    CreationDate: new Date('2026-12-02T00:00:00Z'),
}

describe('AwsBackupAdapter list', () => {
    test('is empty when there are no vaults or plans', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
    })

    test('lists vaults and plans in one table, told apart by type', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) return {BackupVaultList: [VAULT]}
            if (command instanceof ListBackupPlansCommand) return {BackupPlansList: [PLAN]}
            return {}
        })

        const resources = await adapter.list()

        expect(resources.map((resource) => [resource.type, resource.id, resource.name, resource.status])).toEqual([
            ['backup-vault', VAULT_ARN, 'my-vault', 'AVAILABLE'],
            ['backup-plan', PLAN_ARN, 'daily-backup', null],
        ])
        const [vault, plan] = resources
        expect(vault.region).toBe('us-east-1')
        expect(vault.createdAt).toBe('2026-12-01T00:00:00.000Z')
        expect(vault.metadata).toMatchObject({vaultType: 'BACKUP_VAULT', numberOfRecoveryPoints: 0, locked: false})
        expect(vault.unavailableActions).toBeUndefined()
        expect(plan.metadata).toMatchObject({backupPlanId: PLAN_ID, versionId: 'v1', lastExecutionDate: null})
    })

    test('reads fields the runtime leaves out as unknown rather than inventing them', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) return {BackupVaultList: [{BackupVaultArn: VAULT_ARN}]}
            if (command instanceof ListBackupPlansCommand) return {BackupPlansList: [{BackupPlanArn: PLAN_ARN, BackupPlanId: PLAN_ID}]}
            return {}
        })

        const [vault, plan] = await adapter.list()

        expect(vault.name).toBe('my-vault')
        expect(vault.status).toBeNull()
        expect(vault.createdAt).toBeNull()
        expect(vault.metadata).toMatchObject({numberOfRecoveryPoints: null, locked: null, lockDate: null, vaultType: null})
        expect(plan.name).toBe(PLAN_ID)
        expect(plan.metadata.versionId).toBeNull()
    })

    test('a vault that holds recovery points refuses delete and says why', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) return {BackupVaultList: [{...VAULT, NumberOfRecoveryPoints: 3}]}
            return {}
        })

        const [vault] = await adapter.list()

        expect(vault.unavailableActions?.delete).toBe('Only an empty vault can be deleted, and this one holds 3 recovery points.')
    })

    test('follows the token across pages and searches name, id and state', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) {
                return command.input.NextToken
                    ? {BackupVaultList: [{...VAULT, BackupVaultArn: `${VAULT_ARN}-2`, BackupVaultName: 'my-vault-2', VaultState: 'CREATING'}]}
                    : {BackupVaultList: [VAULT], NextToken: 'next-vault'}
            }
            if (command instanceof ListBackupPlansCommand) {
                return command.input.NextToken
                    ? {BackupPlansList: [{...PLAN, BackupPlanArn: `${PLAN_ARN}-2`, BackupPlanId: `${PLAN_ID}-2`, BackupPlanName: 'weekly'}]}
                    : {BackupPlansList: [PLAN], NextToken: 'next-plan'}
            }
            return {}
        })

        expect((await adapter.list()).map((resource) => resource.name)).toEqual(['my-vault', 'my-vault-2', 'daily-backup', 'weekly'])
        expect((await adapter.list({search: 'WEEKLY'})).map((resource) => resource.name)).toEqual(['weekly'])
        expect((await adapter.list({search: 'creating'})).map((resource) => resource.name)).toEqual(['my-vault-2'])
    })
})

describe('AwsBackupAdapter get', () => {
    test('a vault carries its lock state and its access policy, parsed', async () => {
        const policy = {Version: '2012-10-17', Statement: [{Effect: 'Deny', Principal: '*', Action: 'backup:DeleteRecoveryPoint', Resource: '*'}]}
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof DescribeBackupVaultCommand) {
                return {...VAULT, Locked: true, LockDate: new Date('2027-01-01T00:00:00Z'), MinRetentionDays: 7, MaxRetentionDays: 30}
            }
            if (command instanceof GetBackupVaultAccessPolicyCommand) return {Policy: JSON.stringify(policy)}
            return {}
        })

        const resource = await adapter.get(VAULT_ARN)

        expect((sent[0] as DescribeBackupVaultCommand).input).toEqual({BackupVaultName: 'my-vault'})
        expect((sent[1] as GetBackupVaultAccessPolicyCommand).input).toEqual({BackupVaultName: 'my-vault'})
        expect(resource?.metadata).toMatchObject({
            locked: true,
            lockDate: '2027-01-01T00:00:00.000Z',
            minRetentionDays: 7,
            maxRetentionDays: 30,
            accessPolicy: policy,
        })
    })

    test('a vault with no access policy inspects with none', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeBackupVaultCommand) return VAULT
            if (command instanceof GetBackupVaultAccessPolicyCommand) throw notFound('no policy')
            return {}
        })

        const resource = await adapter.get('my-vault')

        expect(resource?.id).toBe(VAULT_ARN)
        expect(resource?.metadata.accessPolicy).toBeNull()
        expect(resource?.metadata.locked).toBe(false)
    })

    test('a policy that does not parse is shown as the runtime sent it', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeBackupVaultCommand) return VAULT
            if (command instanceof GetBackupVaultAccessPolicyCommand) return {Policy: 'not json'}
            return {}
        })

        expect((await adapter.get(VAULT_ARN))?.metadata.accessPolicy).toBe('not json')
    })

    test('a plan carries its rules', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof GetBackupPlanCommand) {
                return {
                    ...PLAN,
                    BackupPlanName: undefined,
                    BackupPlan: {
                        BackupPlanName: 'daily-backup',
                        Rules: [
                            {
                                RuleName: 'daily',
                                RuleId: 'rule-1',
                                TargetBackupVaultName: 'my-vault',
                                ScheduleExpression: 'cron(0 12 * * ? *)',
                                StartWindowMinutes: 60,
                                CompletionWindowMinutes: 120,
                                Lifecycle: {DeleteAfterDays: 35},
                                CopyActions: [{DestinationBackupVaultArn: `${VAULT_ARN}-copy`}],
                            },
                            {RuleName: 'minimal', TargetBackupVaultName: 'my-vault'},
                        ],
                    },
                }
            }
            return {}
        })

        const resource = await adapter.get(PLAN_ARN)

        expect((sent[0] as GetBackupPlanCommand).input).toEqual({BackupPlanId: PLAN_ID})
        expect(resource).toMatchObject({id: PLAN_ARN, type: 'backup-plan', name: 'daily-backup'})
        expect(resource?.metadata.rules).toEqual([
            {
                ruleName: 'daily',
                ruleId: 'rule-1',
                targetBackupVaultName: 'my-vault',
                scheduleExpression: 'cron(0 12 * * ? *)',
                scheduleExpressionTimezone: null,
                startWindowMinutes: 60,
                completionWindowMinutes: 120,
                lifecycle: {moveToColdStorageAfterDays: null, deleteAfterDays: 35},
                enableContinuousBackup: null,
                recoveryPointTags: {},
                copyActions: [{destinationBackupVaultArn: `${VAULT_ARN}-copy`, lifecycle: null}],
            },
            {
                ruleName: 'minimal',
                ruleId: null,
                targetBackupVaultName: 'my-vault',
                scheduleExpression: null,
                scheduleExpressionTimezone: null,
                startWindowMinutes: null,
                completionWindowMinutes: null,
                lifecycle: null,
                enableContinuousBackup: null,
                recoveryPointTags: {},
                copyActions: [],
            },
        ])
    })

    test('is null for a missing vault or plan and does not hide other failures', async () => {
        const missing = createAdapter(async () => {
            throw notFound()
        })
        const denied = createAdapter(async () => {
            throw Object.assign(new Error('denied'), {name: 'AccessDeniedException', $metadata: {httpStatusCode: 403}})
        })

        expect(await missing.get(VAULT_ARN)).toBeNull()
        expect(await missing.get(PLAN_ARN)).toBeNull()
        await expect(denied.get(VAULT_ARN)).rejects.toThrow('denied')
        await expect(denied.get(PLAN_ARN)).rejects.toThrow('denied')
    })
})

describe('AwsBackupAdapter create', () => {
    test('creates a vault with the trimmed name', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {BackupVaultArn: VAULT_ARN, BackupVaultName: 'my-vault', CreationDate: new Date('2026-12-01T00:00:00Z')}
        })

        const resource = await adapter.create({values: {backupVaultName: ' my-vault '}})

        expect(sent[0]).toBeInstanceOf(CreateBackupVaultCommand)
        expect((sent[0] as CreateBackupVaultCommand).input).toEqual({BackupVaultName: 'my-vault'})
        expect(resource).toMatchObject({id: VAULT_ARN, type: 'backup-vault', name: 'my-vault', createdAt: '2026-12-01T00:00:00.000Z'})
    })

    test('rejects a missing or malformed name before any request', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await expect(adapter.create({values: {}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {backupVaultName: '  '}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {backupVaultName: 'a'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {backupVaultName: 'has space'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {backupVaultName: 'x'.repeat(51)}})).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toHaveLength(0)
    })
})

describe('AwsBackupAdapter delete', () => {
    test('deletes a vault by its name and a plan by its id', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete(VAULT_ARN)
        await adapter.delete(PLAN_ARN)

        expect(sent[0]).toBeInstanceOf(DeleteBackupVaultCommand)
        expect((sent[0] as DeleteBackupVaultCommand).input).toEqual({BackupVaultName: 'my-vault'})
        expect(sent[1]).toBeInstanceOf(DeleteBackupPlanCommand)
        expect((sent[1] as DeleteBackupPlanCommand).input).toEqual({BackupPlanId: PLAN_ID})
    })

    test('passes the runtime refusal of a vault that is not empty through', async () => {
        const adapter = createAdapter(async () => {
            throw Object.assign(new Error('Backup vault cannot be deleted because it contains recovery points'), {
                name: 'InvalidRequestException',
                $metadata: {httpStatusCode: 400},
            })
        })

        await expect(adapter.delete(VAULT_ARN)).rejects.toThrow('contains recovery points')
    })
})

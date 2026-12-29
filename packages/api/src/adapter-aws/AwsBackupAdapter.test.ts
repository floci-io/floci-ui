import {describe, expect, test} from 'bun:test'
import {
    BackupServiceException,
    CreateBackupVaultCommand,
    DeleteBackupPlanCommand,
    DeleteBackupVaultCommand,
    DescribeBackupVaultCommand,
    GetBackupPlanCommand,
    GetBackupVaultAccessPolicyCommand,
    InvalidRequestException,
    ListBackupPlansCommand,
    ListBackupVaultsCommand,
    ResourceNotFoundException,
    type BackupClient,
} from '@aws-sdk/client-backup'
import {AwsBackupAdapter} from './AwsBackupAdapter'
import {mapAwsSdkError} from './awsErrors'
import {RuntimeError, ValidationError, toHttpError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsBackupAdapter({send} as unknown as BackupClient)
}

/** Floci answers a missing vault, plan or access policy with ResourceNotFoundException and status 400. */
function notFound(message: string) {
    return new ResourceNotFoundException({message, $metadata: {httpStatusCode: 400}})
}

/** Floci refuses a delete it cannot do with InvalidRequestException and status 400. */
function refusal(message: string) {
    return new InvalidRequestException({message, $metadata: {httpStatusCode: 400}})
}

/**
 * Floci's IAM enforcement denies a REST-JSON request with 403 AccessDeniedException. The Backup
 * model does not declare that name, so the SDK raises it as the service's base exception.
 */
function denied(action: string, resource: string) {
    return new BackupServiceException({
        name: 'AccessDeniedException',
        $fault: 'client',
        $metadata: {httpStatusCode: 403},
        message: `User: arn:aws:iam::000000000000:user/reader is not authorized to perform: ${action} on resource: ${resource} because no identity-based policy allows the ${action} action`,
    })
}

const VAULT_ARN = 'arn:aws:backup:us-east-1:000000000000:backup-vault:my-vault'
const PLAN_ID = '8f81f553-3a74-4a3f-b93d-b3360dc80c50'
const PLAN_ARN = `arn:aws:backup:us-east-1:000000000000:backup-plan:${PLAN_ID}`

/** A standard vault as Floci answers for it: Floci sets VaultState only on logically air-gapped vaults. */
const VAULT = {
    BackupVaultArn: VAULT_ARN,
    BackupVaultName: 'my-vault',
    VaultType: 'BACKUP_VAULT',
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
            ['backup-vault', VAULT_ARN, 'my-vault', null],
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

    test('a plan listed without an ARN is inspected and deleted by its plan id', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof ListBackupPlansCommand) return {BackupPlansList: [{BackupPlanId: PLAN_ID, BackupPlanName: 'daily-backup'}]}
            if (command instanceof GetBackupPlanCommand) return {BackupPlanId: PLAN_ID, BackupPlan: {BackupPlanName: 'daily-backup', Rules: []}}
            return {}
        })

        const [plan] = await adapter.list()
        const inspected = await adapter.get(plan.id)
        await adapter.delete(plan.id)

        expect(plan).toMatchObject({id: `backup-plan:${PLAN_ID}`, type: 'backup-plan', region: null})
        expect(inspected).toMatchObject({id: `backup-plan:${PLAN_ID}`, name: 'daily-backup', metadata: {rules: []}})
        const gets = sent.filter((command) => command instanceof GetBackupPlanCommand) as GetBackupPlanCommand[]
        const deletes = sent.filter((command) => command instanceof DeleteBackupPlanCommand) as DeleteBackupPlanCommand[]
        expect(gets.map((command) => command.input)).toEqual([{BackupPlanId: PLAN_ID}])
        expect(deletes.map((command) => command.input)).toEqual([{BackupPlanId: PLAN_ID}])
    })

    test('a vault that holds recovery points refuses delete and says why', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) {
                return {BackupVaultList: [
                    {...VAULT, NumberOfRecoveryPoints: 3},
                    {...VAULT, BackupVaultArn: `${VAULT_ARN}-1`, BackupVaultName: 'my-vault-1', NumberOfRecoveryPoints: 1},
                ]}
            }
            return {}
        })

        const [many, one] = await adapter.list()

        expect(many.unavailableActions?.delete).toBe('Only an empty vault can be deleted, and this one holds 3 recovery points.')
        expect(one.unavailableActions?.delete).toBe('Only an empty vault can be deleted, and this one holds 1 recovery point.')
    })

    test('sends each list its own next token and searches name, id and state', async () => {
        const vaultInputs: unknown[] = []
        const planInputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) {
                vaultInputs.push(command.input)
                if (command.input.NextToken === undefined) return {BackupVaultList: [VAULT], NextToken: 'next-vault'}
                // AWS reports a VaultState for every vault, so this page is shaped like AWS rather than Floci.
                if (command.input.NextToken === 'next-vault') {
                    return {BackupVaultList: [{...VAULT, BackupVaultArn: `${VAULT_ARN}-2`, BackupVaultName: 'my-vault-2', VaultState: 'CREATING'}]}
                }
            }
            if (command instanceof ListBackupPlansCommand) {
                planInputs.push(command.input)
                if (command.input.NextToken === undefined) return {BackupPlansList: [PLAN], NextToken: 'next-plan'}
                if (command.input.NextToken === 'next-plan') {
                    return {BackupPlansList: [{...PLAN, BackupPlanArn: `${PLAN_ARN}-2`, BackupPlanId: `${PLAN_ID}-2`, BackupPlanName: 'weekly'}]}
                }
            }
            throw new Error(`unexpected request ${JSON.stringify((command as {input?: unknown}).input)}`)
        })

        expect((await adapter.list()).map((resource) => resource.name)).toEqual(['my-vault', 'my-vault-2', 'daily-backup', 'weekly'])
        expect(vaultInputs).toEqual([{NextToken: undefined}, {NextToken: 'next-vault'}])
        expect(planInputs).toEqual([{NextToken: undefined}, {NextToken: 'next-plan'}])
        expect((await adapter.list({search: 'WEEKLY'})).map((resource) => resource.name)).toEqual(['weekly'])
        expect((await adapter.list({search: 'creating'})).map((resource) => resource.name)).toEqual(['my-vault-2'])
    })

    test('stops after 100 pages of a runtime that never stops paging, for vaults and for plans', async () => {
        const vaultPages: unknown[] = []
        const endlessVaults = createAdapter(async (command) => {
            if (command instanceof ListBackupVaultsCommand) {
                vaultPages.push(command.input)
                return {BackupVaultList: [], NextToken: 'same'}
            }
            return {}
        })
        const planPages: unknown[] = []
        const endlessPlans = createAdapter(async (command) => {
            if (command instanceof ListBackupPlansCommand) {
                planPages.push(command.input)
                return {BackupPlansList: [], NextToken: 'same'}
            }
            return {}
        })

        await expect(endlessVaults.list()).rejects.toBeInstanceOf(RuntimeError)
        await expect(endlessPlans.list()).rejects.toBeInstanceOf(RuntimeError)
        expect(vaultPages).toHaveLength(100)
        expect(planPages).toHaveLength(100)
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
            if (command instanceof GetBackupVaultAccessPolicyCommand) throw notFound('No access policy found for backup vault: my-vault')
            return {}
        })

        const resource = await adapter.get('my-vault')

        expect(resource?.id).toBe(VAULT_ARN)
        expect(resource?.metadata.accessPolicy).toBeNull()
        expect(resource?.metadata.locked).toBe(false)
    })

    test('a denied policy read fails the inspect instead of reading as no policy', async () => {
        const denial = denied('backup:GetBackupVaultAccessPolicy', VAULT_ARN)
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeBackupVaultCommand) return VAULT
            if (command instanceof GetBackupVaultAccessPolicyCommand) throw denial
            return {}
        })

        const failure = await adapter.get(VAULT_ARN).catch((error: unknown) => error)

        expect(failure).toBe(denial)
        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({status: 403, body: {code: 'access_denied', detail: denial.message}})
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
                                TargetLogicallyAirGappedBackupVaultArn: 'arn:aws:backup:us-east-1:000000000000:backup-vault:air-gapped',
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
                targetLogicallyAirGappedBackupVaultArn: 'arn:aws:backup:us-east-1:000000000000:backup-vault:air-gapped',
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
                targetLogicallyAirGappedBackupVaultArn: null,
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
        const missing = createAdapter(async (command) => {
            if (command instanceof DescribeBackupVaultCommand) throw notFound('Backup vault not found: my-vault')
            throw notFound(`Backup plan not found: ${PLAN_ID}`)
        })
        const refused = createAdapter(async (command) => {
            if (command instanceof DescribeBackupVaultCommand) throw denied('backup:DescribeBackupVault', VAULT_ARN)
            throw denied('backup:GetBackupPlan', PLAN_ARN)
        })

        expect(await missing.get(VAULT_ARN)).toBeNull()
        expect(await missing.get(PLAN_ARN)).toBeNull()
        await expect(refused.get(VAULT_ARN)).rejects.toThrow('is not authorized to perform: backup:DescribeBackupVault')
        await expect(refused.get(PLAN_ARN)).rejects.toThrow('is not authorized to perform: backup:GetBackupPlan')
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

    test('fails instead of inventing a vault when the runtime returns no ARN', async () => {
        await expect(createAdapter(async () => ({})).create({values: {backupVaultName: 'my-vault'}})).rejects.toBeInstanceOf(RuntimeError)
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

    test('passes the runtime refusal of a vault that is not empty through as a 400 with its message', async () => {
        const refused = refusal('Non-empty backup vault cannot be deleted: my-vault')
        const adapter = createAdapter(async (command) => {
            if (command instanceof DeleteBackupVaultCommand) throw refused
            return {}
        })

        const failure = await adapter.delete(VAULT_ARN).catch((error: unknown) => error)

        expect(failure).toBe(refused)
        expect(toHttpError(failure, mapAwsSdkError)).toEqual({
            status: 400,
            body: {error: refused.message, code: 'invalid_request', message: refused.message},
        })
    })

    test('passes the runtime refusal of a plan that still has selections through as a 400 with its message', async () => {
        const refused = refusal('Backup plan has active selections and cannot be deleted')
        const adapter = createAdapter(async (command) => {
            if (command instanceof DeleteBackupPlanCommand) throw refused
            return {}
        })

        const failure = await adapter.delete(PLAN_ARN).catch((error: unknown) => error)

        expect(failure).toBe(refused)
        expect(toHttpError(failure, mapAwsSdkError)).toEqual({
            status: 400,
            body: {error: refused.message, code: 'invalid_request', message: refused.message},
        })
    })
})

describe('AwsBackupAdapter health', () => {
    test('asks the runtime for a single vault', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {}
        }).health()

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(ListBackupVaultsCommand)
        expect((sent[0] as ListBackupVaultsCommand).input).toEqual({MaxResults: 1})
    })
})

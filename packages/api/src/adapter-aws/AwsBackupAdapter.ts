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
    type BackupPlansListMember,
    type BackupRule,
    type BackupVaultListMember,
    type Lifecycle,
} from '@aws-sdk/client-backup'
import {regionFromArn} from './arnRegion'
import {AWS_BACKUP_VAULT_NAME_MESSAGE, AWS_BACKUP_VAULT_NAME_PATTERN, awsBackupSchema} from '../cloud-spi/backupSchema'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * AWS Backup through Floci core, which serves the backup REST-JSON API. Every
 * call here is one the floci/floci Backup service documents:
 *
 *   ListBackupVaults, DescribeBackupVault, CreateBackupVault, DeleteBackupVault
 *   GetBackupVaultAccessPolicy
 *   ListBackupPlans, GetBackupPlan, DeleteBackupPlan
 *
 * Vaults and plans are told apart by their ARN: a vault's ends
 * `backup-vault:<name>`, a plan's `backup-plan:<id>`. The id a resource carries
 * is its ARN; the calls take the vault name or the plan id read from it.
 * Inspecting a vault adds its access policy, and a plan its rules. A vault that
 * holds recovery points refuses delete, as the runtime does.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

const PLAN_ID = /(?:^|:)backup-plan:([^:]+)$/
const VAULT_NAME = /:backup-vault:([^:]+)$/

export class AwsBackupAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'backup' as const

    constructor(private readonly backup: BackupClient) {}

    schema(): ServiceSchema {
        return awsBackupSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const [vaults, plans] = await Promise.all([this.listVaults(), this.listPlans()])
        const resources = [...vaults.map(vaultResource), ...plans.map(planResource)]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const planId = planIdOf(id)
        return planId ? this.getPlan(planId) : this.getVault(vaultNameOf(id))
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = vaultName(input.values.backupVaultName)
        const created = await this.backup.send(new CreateBackupVaultCommand({BackupVaultName: name}))
        if (!created.BackupVaultArn) throw new RuntimeError('AWS Backup did not return the created vault')
        return vaultResource({
            BackupVaultArn: created.BackupVaultArn,
            BackupVaultName: created.BackupVaultName ?? name,
            CreationDate: created.CreationDate,
        })
    }

    async delete(id: string): Promise<void> {
        const planId = planIdOf(id)
        if (planId) {
            await this.backup.send(new DeleteBackupPlanCommand({BackupPlanId: planId}))
            return
        }
        await this.backup.send(new DeleteBackupVaultCommand({BackupVaultName: vaultNameOf(id)}))
    }

    async health(): Promise<void> {
        await this.backup.send(new ListBackupVaultsCommand({MaxResults: 1}))
    }

    private async getVault(name: string): Promise<CloudResource | null> {
        let vault
        try {
            vault = await this.backup.send(new DescribeBackupVaultCommand({BackupVaultName: name}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const resource = vaultResource(vault)
        return {...resource, metadata: {...resource.metadata, accessPolicy: await this.accessPolicy(name)}}
    }

    private async accessPolicy(name: string): Promise<unknown> {
        try {
            const response = await this.backup.send(new GetBackupVaultAccessPolicyCommand({BackupVaultName: name}))
            return policyView(response.Policy)
        } catch (error) {
            // A vault with no access policy answers ResourceNotFoundException.
            if (isNotFound(error)) return null
            throw error
        }
    }

    private async getPlan(planId: string): Promise<CloudResource | null> {
        let plan
        try {
            plan = await this.backup.send(new GetBackupPlanCommand({BackupPlanId: planId}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const resource = planResource({
            BackupPlanArn: plan.BackupPlanArn,
            BackupPlanId: plan.BackupPlanId ?? planId,
            BackupPlanName: plan.BackupPlan?.BackupPlanName,
            VersionId: plan.VersionId,
            CreatorRequestId: plan.CreatorRequestId,
            CreationDate: plan.CreationDate,
            LastExecutionDate: plan.LastExecutionDate,
        })
        return {...resource, metadata: {...resource.metadata, rules: (plan.BackupPlan?.Rules ?? []).map(ruleView)}}
    }

    private async listVaults(): Promise<BackupVaultListMember[]> {
        const vaults: BackupVaultListMember[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.backup.send(new ListBackupVaultsCommand({NextToken: nextToken}))
            vaults.push(...(response.BackupVaultList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return vaults
        }
        throw new RuntimeError(`AWS Backup kept returning vault pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listPlans(): Promise<BackupPlansListMember[]> {
        const plans: BackupPlansListMember[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.backup.send(new ListBackupPlansCommand({NextToken: nextToken}))
            plans.push(...(response.BackupPlansList ?? []))
            nextToken = response.NextToken
            if (!nextToken) return plans
        }
        throw new RuntimeError(`AWS Backup kept returning plan pages after ${MAX_PAGES}; refusing a partial list`)
    }
}

function vaultResource(vault: BackupVaultListMember): CloudResource {
    const arn = vault.BackupVaultArn ?? ''
    const name = vault.BackupVaultName || vaultNameOf(arn)
    const recoveryPoints = vault.NumberOfRecoveryPoints ?? null
    return {
        id: arn || name,
        name,
        cloud: 'aws',
        service: 'backup',
        type: 'backup-vault',
        region: regionFromArn(arn),
        createdAt: vault.CreationDate?.toISOString() ?? null,
        status: vault.VaultState ?? null,
        ...(recoveryPoints ? {unavailableActions: {delete: notEmptyReason(recoveryPoints)}} : {}),
        metadata: {
            provider: 'aws',
            arn: arn || null,
            vaultType: vault.VaultType ?? null,
            numberOfRecoveryPoints: recoveryPoints,
            encryptionKeyArn: vault.EncryptionKeyArn ?? null,
            creatorRequestId: vault.CreatorRequestId ?? null,
            locked: vault.Locked ?? null,
            lockDate: vault.LockDate?.toISOString() ?? null,
            minRetentionDays: vault.MinRetentionDays ?? null,
            maxRetentionDays: vault.MaxRetentionDays ?? null,
        },
    }
}

function planResource(plan: BackupPlansListMember): CloudResource {
    const planId = plan.BackupPlanId ?? ''
    const arn = plan.BackupPlanArn ?? ''
    return {
        id: arn || `backup-plan:${planId}`,
        name: plan.BackupPlanName || planId,
        cloud: 'aws',
        service: 'backup',
        type: 'backup-plan',
        region: regionFromArn(arn),
        createdAt: plan.CreationDate?.toISOString() ?? null,
        status: null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            backupPlanId: planId || null,
            versionId: plan.VersionId ?? null,
            creatorRequestId: plan.CreatorRequestId ?? null,
            lastExecutionDate: plan.LastExecutionDate?.toISOString() ?? null,
        },
    }
}

function ruleView(rule: BackupRule) {
    return {
        ruleName: rule.RuleName ?? null,
        ruleId: rule.RuleId ?? null,
        targetBackupVaultName: rule.TargetBackupVaultName ?? null,
        targetLogicallyAirGappedBackupVaultArn: rule.TargetLogicallyAirGappedBackupVaultArn ?? null,
        scheduleExpression: rule.ScheduleExpression ?? null,
        scheduleExpressionTimezone: rule.ScheduleExpressionTimezone ?? null,
        startWindowMinutes: rule.StartWindowMinutes ?? null,
        completionWindowMinutes: rule.CompletionWindowMinutes ?? null,
        lifecycle: lifecycleView(rule.Lifecycle),
        enableContinuousBackup: rule.EnableContinuousBackup ?? null,
        recoveryPointTags: rule.RecoveryPointTags ?? {},
        copyActions: (rule.CopyActions ?? []).map((action) => ({
            destinationBackupVaultArn: action.DestinationBackupVaultArn ?? null,
            lifecycle: lifecycleView(action.Lifecycle),
        })),
    }
}

function lifecycleView(lifecycle: Lifecycle | undefined) {
    if (!lifecycle) return null
    return {
        moveToColdStorageAfterDays: lifecycle.MoveToColdStorageAfterDays ?? null,
        deleteAfterDays: lifecycle.DeleteAfterDays ?? null,
    }
}

/** The runtime stores the policy as a JSON document; show it parsed, or as sent when it does not parse. */
function policyView(policy: string | undefined): unknown {
    if (!policy) return null
    try {
        return JSON.parse(policy)
    } catch {
        return policy
    }
}

function notEmptyReason(recoveryPoints: number): string {
    const points = recoveryPoints === 1 ? '1 recovery point' : `${recoveryPoints} recovery points`
    return `Only an empty vault can be deleted, and this one holds ${points}.`
}

function planIdOf(id: string): string | null {
    return PLAN_ID.exec(id)?.[1] ?? null
}

/** The vault name an ARN ends with, or the id itself when it is already a name. */
function vaultNameOf(id: string): string {
    return VAULT_NAME.exec(id)?.[1] ?? id
}

function vaultName(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError('backupVaultName is required')
    const name = value.trim()
    if (!new RegExp(AWS_BACKUP_VAULT_NAME_PATTERN).test(name)) throw new ValidationError(AWS_BACKUP_VAULT_NAME_MESSAGE)
    return name
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.status]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** AWS Backup answers a missing vault, plan or policy with ResourceNotFoundException and status 400. */
function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'ResourceNotFoundException' || value.$metadata?.httpStatusCode === 404
}

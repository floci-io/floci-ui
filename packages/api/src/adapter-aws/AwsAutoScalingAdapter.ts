import {
    CreateAutoScalingGroupCommand,
    DeleteAutoScalingGroupCommand,
    DescribeAutoScalingGroupsCommand,
    DescribePoliciesCommand,
    DescribeScalingActivitiesCommand,
    UpdateAutoScalingGroupCommand,
    type Activity,
    type AutoScalingClient,
    type AutoScalingGroup,
    type LaunchTemplateSpecification,
    type ScalingPolicy,
} from '@aws-sdk/client-auto-scaling'
import {resolveRegion} from '../aws'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {AUTO_SCALING_MAX_CAPACITY, awsAutoScalingSchema} from '../cloud-spi/autoScalingSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
    UpdateResourceInput,
} from '../cloud-spi/types'
import {regionFromArn} from './arnRegion'

/** Bound on token hops so a runtime that repeats or never clears NextToken cannot loop forever. */
const MAX_PAGES = 100

/**
 * EC2 Auto Scaling groups through Floci core.
 *
 * Uses the base64url-encoded AutoScalingGroupName as the path-safe resource id,
 * keeping the raw group name as the display name so names such as `.` and `..`
 * or `/` survive URL path normalization.
 */
export class AwsAutoScalingAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'autoscaling' as const

    constructor(
        private readonly autoScaling: AutoScalingClient,
        private readonly region: string = resolveRegion(),
    ) {}

    schema(): ServiceSchema {
        return awsAutoScalingSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const groups = await this.listGroups()
        const resources = groups.map((group) => toResource(group, this.region))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matchesSearch(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const name = decodeGroupId(id)
        const group = await this.describeGroup(name)
        if (!group) return null

        const [activities, policies] = await Promise.all([
            this.listActivities(name),
            this.listPolicies(name),
        ])

        const resource = toResource(group, this.region)
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                scalingActivities: activities.map(activityView),
                scalingPolicies: policies.map(policyView),
            },
        }
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values ?? {}
        const name = stringValue(values.autoScalingGroupName ?? values.name)
        if (!name || name.length > 255) {
            throw new ValidationError('autoScalingGroupName is required and must be at most 255 characters.')
        }

        const minSize = parseNonNegativeInt(values.minSize, 'minSize', true)!
        const maxSize = parseNonNegativeInt(values.maxSize, 'maxSize', true)!
        if (maxSize < minSize) {
            throw new ValidationError('maxSize must be greater than or equal to minSize.')
        }

        const desiredCapacity = parseNonNegativeInt(values.desiredCapacity, 'desiredCapacity', false)
        if (desiredCapacity !== undefined && (desiredCapacity < minSize || desiredCapacity > maxSize)) {
            throw new ValidationError('desiredCapacity must be between minSize and maxSize.')
        }

        const launchSource = resolveLaunchSource(values)
        const availabilityZones = splitCsv(values.availabilityZones)
        const subnets = splitCsv(values.vpcZoneIdentifier)

        await this.autoScaling.send(
            new CreateAutoScalingGroupCommand({
                AutoScalingGroupName: name,
                MinSize: minSize,
                MaxSize: maxSize,
                ...(desiredCapacity !== undefined ? {DesiredCapacity: desiredCapacity} : {}),
                ...launchSource,
                ...(availabilityZones.length > 0 ? {AvailabilityZones: availabilityZones} : {}),
                ...(subnets.length > 0 ? {VPCZoneIdentifier: subnets.join(',')} : {}),
            }),
        )

        const created = await this.get(encodeGroupId(name)).catch(() => null)
        return (
            created ??
            toResource(
                {
                    AutoScalingGroupName: name,
                    MinSize: minSize,
                    MaxSize: maxSize,
                    DesiredCapacity: desiredCapacity ?? minSize,
                    DefaultCooldown: undefined,
                    AvailabilityZones: availabilityZones,
                    HealthCheckType: undefined,
                    CreatedTime: undefined,
                    LaunchConfigurationName: launchSource.LaunchConfigurationName,
                    LaunchTemplate: launchSource.LaunchTemplate,
                    VPCZoneIdentifier: subnets.length > 0 ? subnets.join(',') : undefined,
                },
                this.region,
            )
        )
    }

    async update(id: string, input: UpdateResourceInput): Promise<CloudResource> {
        const name = decodeGroupId(id)
        const values = input.values ?? {}

        const minSize = parseNonNegativeInt(values.minSize, 'minSize', false)
        const maxSize = parseNonNegativeInt(values.maxSize, 'maxSize', false)
        const desiredCapacity = parseNonNegativeInt(values.desiredCapacity, 'desiredCapacity', false)

        if (minSize === undefined && maxSize === undefined && desiredCapacity === undefined) {
            throw new ValidationError('At least one capacity field (minSize, maxSize, or desiredCapacity) must be provided to update.')
        }

        const current = await this.describeGroup(name)
        if (!current) {
            throw new NotFoundError(`Auto Scaling group ${name} does not exist`)
        }

        const effectiveMin = minSize ?? current.MinSize ?? 0
        const effectiveMax = maxSize ?? current.MaxSize ?? 0

        if (effectiveMax < effectiveMin) {
            throw new ValidationError('maxSize must be greater than or equal to minSize.')
        }
        // When desiredCapacity is omitted, AWS adjusts the group's current desired capacity to stay within the new bounds.
        if (desiredCapacity !== undefined && (desiredCapacity < effectiveMin || desiredCapacity > effectiveMax)) {
            throw new ValidationError('desiredCapacity must be between minSize and maxSize.')
        }

        await this.autoScaling.send(
            new UpdateAutoScalingGroupCommand({
                AutoScalingGroupName: name,
                ...(minSize !== undefined ? {MinSize: minSize} : {}),
                ...(maxSize !== undefined ? {MaxSize: maxSize} : {}),
                ...(desiredCapacity !== undefined ? {DesiredCapacity: desiredCapacity} : {}),
            }),
        )

        const updated = await this.get(encodeGroupId(name))
        if (!updated) {
            throw new RuntimeError(`Auto Scaling did not return group ${name} after updating it`)
        }
        return updated
    }

    async delete(id: string): Promise<void> {
        const name = decodeGroupId(id)
        try {
            await this.autoScaling.send(new DeleteAutoScalingGroupCommand({AutoScalingGroupName: name}))
        } catch (error) {
            if (isGroupNotFoundError(error)) {
                throw new NotFoundError(`Auto Scaling group ${name} does not exist`)
            }
            throw error
        }
    }

    async health(): Promise<void> {
        await this.autoScaling.send(new DescribeAutoScalingGroupsCommand({MaxRecords: 1}))
    }

    private async describeGroup(name: string): Promise<AutoScalingGroup | null> {
        const res = await this.autoScaling.send(
            new DescribeAutoScalingGroupsCommand({AutoScalingGroupNames: [name]}),
        )
        return res.AutoScalingGroups?.[0] ?? null
    }

    private listGroups(): Promise<AutoScalingGroup[]> {
        return this.collectPages('DescribeAutoScalingGroups', async (nextToken) => {
            const res = await this.autoScaling.send(
                new DescribeAutoScalingGroupsCommand(nextToken ? {NextToken: nextToken} : {}),
            )
            return {items: res.AutoScalingGroups ?? [], nextToken: res.NextToken}
        })
    }

    private listActivities(groupName: string): Promise<Activity[]> {
        return this.collectPages('DescribeScalingActivities', async (nextToken) => {
            const res = await this.autoScaling.send(
                new DescribeScalingActivitiesCommand({
                    AutoScalingGroupName: groupName,
                    ...(nextToken ? {NextToken: nextToken} : {}),
                }),
            )
            return {items: res.Activities ?? [], nextToken: res.NextToken}
        })
    }

    private listPolicies(groupName: string): Promise<ScalingPolicy[]> {
        return this.collectPages('DescribePolicies', async (nextToken) => {
            const res = await this.autoScaling.send(
                new DescribePoliciesCommand({
                    AutoScalingGroupName: groupName,
                    ...(nextToken ? {NextToken: nextToken} : {}),
                }),
            )
            return {items: res.ScalingPolicies ?? [], nextToken: res.NextToken}
        })
    }

    private async collectPages<T>(
        operation: string,
        fetchPage: (nextToken?: string) => Promise<{items: T[]; nextToken?: string}>,
    ): Promise<T[]> {
        const items: T[] = []
        const seenTokens = new Set<string>()
        let nextToken: string | undefined

        for (let page = 0; page < MAX_PAGES; page++) {
            const res = await fetchPage(nextToken)
            items.push(...res.items)
            nextToken = res.nextToken || undefined
            if (!nextToken) return items
            if (seenTokens.has(nextToken)) {
                throw new RuntimeError(`Auto Scaling ${operation} repeated a continuation token`)
            }
            seenTokens.add(nextToken)
        }

        throw new RuntimeError(`Auto Scaling kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }
}

function toResource(group: AutoScalingGroup, fallbackRegion: string): CloudResource {
    const name = group.AutoScalingGroupName ?? ''
    const arn = group.AutoScalingGroupARN ?? null
    const instances = (group.Instances ?? []).map((instance) => ({
        instanceId: instance.InstanceId ?? '',
        availabilityZone: instance.AvailabilityZone ?? null,
        lifecycleState: instance.LifecycleState ?? null,
        healthStatus: instance.HealthStatus ?? null,
        protectedFromScaleIn: instance.ProtectedFromScaleIn ?? false,
    }))
    const tags = (group.Tags ?? []).map((tag) => ({
        key: tag.Key ?? '',
        value: tag.Value ?? '',
        propagateAtLaunch: tag.PropagateAtLaunch,
    }))

    return {
        id: encodeGroupId(name),
        name,
        cloud: 'aws',
        service: 'autoscaling',
        type: 'auto-scaling-group',
        region: regionFromArn(arn ?? undefined) ?? fallbackRegion,
        createdAt: group.CreatedTime?.toISOString() ?? null,
        status: group.Status ?? null,
        metadata: {
            provider: 'aws',
            arn,
            minSize: group.MinSize ?? 0,
            maxSize: group.MaxSize ?? 0,
            desiredCapacity: group.DesiredCapacity ?? 0,
            defaultCooldown: group.DefaultCooldown ?? null,
            healthCheckType: group.HealthCheckType ?? null,
            healthCheckGracePeriod: group.HealthCheckGracePeriod ?? null,
            launchSource: formatLaunchSource(group),
            launchConfigurationName: group.LaunchConfigurationName ?? null,
            launchTemplate: group.LaunchTemplate
                ? {
                      id: group.LaunchTemplate.LaunchTemplateId ?? null,
                      name: group.LaunchTemplate.LaunchTemplateName ?? null,
                      version: group.LaunchTemplate.Version ?? null,
                  }
                : null,
            availabilityZones: group.AvailabilityZones ?? [],
            vpcZoneIdentifier: group.VPCZoneIdentifier ?? null,
            subnetIds: splitCsv(group.VPCZoneIdentifier),
            instanceCount: instances.length,
            instances,
            targetGroupArns: group.TargetGroupARNs ?? [],
            loadBalancerNames: group.LoadBalancerNames ?? [],
            suspendedProcesses: (group.SuspendedProcesses ?? [])
                .map((process) => process.ProcessName)
                .filter((processName): processName is string => Boolean(processName)),
            terminationPolicies: group.TerminationPolicies ?? [],
            tags,
        },
    }
}

function formatLaunchSource(group: AutoScalingGroup): string | null {
    if (group.LaunchConfigurationName) return group.LaunchConfigurationName
    if (group.LaunchTemplate) {
        const target = group.LaunchTemplate.LaunchTemplateName || group.LaunchTemplate.LaunchTemplateId
        if (!target) return null
        return group.LaunchTemplate.Version ? `${target} (${group.LaunchTemplate.Version})` : target
    }
    if (group.MixedInstancesPolicy) return 'MixedInstancesPolicy'
    return null
}

function activityView(activity: Activity) {
    return {
        activityId: activity.ActivityId ?? '',
        statusCode: activity.StatusCode ?? null,
        progress: activity.Progress ?? null,
        description: activity.Description ?? null,
        cause: activity.Cause ?? null,
        statusMessage: activity.StatusMessage ?? null,
        startTime: activity.StartTime?.toISOString() ?? null,
        endTime: activity.EndTime?.toISOString() ?? null,
    }
}

function policyView(policy: ScalingPolicy) {
    return {
        policyName: policy.PolicyName ?? '',
        policyArn: policy.PolicyARN ?? null,
        policyType: policy.PolicyType ?? null,
        adjustmentType: policy.AdjustmentType ?? null,
        scalingAdjustment: policy.ScalingAdjustment ?? null,
        cooldown: policy.Cooldown ?? null,
        enabled: policy.Enabled ?? null,
    }
}

function resolveLaunchSource(values: Record<string, unknown>): {
    LaunchConfigurationName?: string
    LaunchTemplate?: LaunchTemplateSpecification
    InstanceId?: string
} {
    const launchConfigurationName = stringValue(values.launchConfigurationName)
    const launchTemplateId = stringValue(values.launchTemplateId)
    const launchTemplateName = stringValue(values.launchTemplateName)
    const launchTemplateVersion = stringValue(values.launchTemplateVersion)
    const instanceId = stringValue(values.instanceId)

    const hasLaunchTemplate = Boolean(launchTemplateId || launchTemplateName)
    if (launchTemplateVersion && !hasLaunchTemplate) {
        throw new ValidationError('launchTemplateVersion requires launchTemplateId or launchTemplateName.')
    }
    if (launchTemplateId && launchTemplateName) {
        throw new ValidationError('Provide either launchTemplateId or launchTemplateName, not both.')
    }

    const sourceCount =
        Number(Boolean(launchConfigurationName)) + Number(hasLaunchTemplate) + Number(Boolean(instanceId))
    if (sourceCount === 0) {
        throw new ValidationError('Provide a launchConfigurationName, launch template, or instanceId.')
    }
    if (sourceCount > 1) {
        throw new ValidationError('Provide only one launch source: launch configuration, launch template, or instance ID.')
    }

    if (launchConfigurationName) {
        return {LaunchConfigurationName: launchConfigurationName}
    }
    if (hasLaunchTemplate) {
        return {
            LaunchTemplate: {
                ...(launchTemplateId ? {LaunchTemplateId: launchTemplateId} : {}),
                ...(launchTemplateName ? {LaunchTemplateName: launchTemplateName} : {}),
                ...(launchTemplateVersion ? {Version: launchTemplateVersion} : {}),
            },
        }
    }
    return {InstanceId: instanceId}
}

function parseNonNegativeInt(value: unknown, field: string, required: boolean): number | undefined {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
        if (required) throw new ValidationError(`${field} is required.`)
        return undefined
    }
    const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
    if (!/^(0|[1-9]\d*)$/.test(raw)) {
        throw new ValidationError(`${field} must be a whole number between 0 and ${AUTO_SCALING_MAX_CAPACITY}.`)
    }
    const parsed = Number(raw)
    if (!Number.isSafeInteger(parsed) || parsed > AUTO_SCALING_MAX_CAPACITY) {
        throw new ValidationError(`${field} must be a whole number between 0 and ${AUTO_SCALING_MAX_CAPACITY}.`)
    }
    return parsed
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function splitCsv(value: unknown): string[] {
    if (typeof value !== 'string') return []
    return value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
}

function matchesSearch(resource: CloudResource, search: string): boolean {
    const zones = Array.isArray(resource.metadata.availabilityZones)
        ? (resource.metadata.availabilityZones as string[])
        : []
    return [
        resource.name,
        resource.metadata.arn,
        resource.metadata.launchSource,
        resource.metadata.vpcZoneIdentifier,
        ...zones,
    ].some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

function isGroupNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const err = error as {name?: string; message?: string; $metadata?: {httpStatusCode?: number}}
    if (err.$metadata?.httpStatusCode === 404) return true
    if (err.name === 'ResourceNotFound' || err.name === 'ResourceNotFoundException') return true
    return err.name === 'ValidationError' && typeof err.message === 'string' && /not found/i.test(err.message)
}

function encodeGroupId(name: string): string {
    return Buffer.from(name, 'utf8').toString('base64url')
}

function decodeGroupId(id: string): string {
    const name = Buffer.from(id, 'base64url').toString('utf8')
    if (!name || name.length > 255 || encodeGroupId(name) !== id) {
        throw new ValidationError('Invalid Auto Scaling group id.')
    }
    return name
}

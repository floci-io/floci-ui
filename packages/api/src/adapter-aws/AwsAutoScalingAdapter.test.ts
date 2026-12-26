import {describe, expect, test} from 'bun:test'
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
    type ScalingPolicy,
} from '@aws-sdk/client-auto-scaling'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {autoScalingValidations} from '../cloud-spi/autoScalingSchema'
import {AwsAutoScalingAdapter} from './AwsAutoScalingAdapter'

const GROUP_ARN =
    'arn:aws:autoscaling:us-west-2:000000000000:autoScalingGroup:11111111-1111-1111-1111-111111111111:autoScalingGroupName/web-asg'

function idFor(name: string): string {
    return Buffer.from(name, 'utf8').toString('base64url')
}

function sampleGroup(overrides: Partial<AutoScalingGroup> = {}): AutoScalingGroup {
    return {
        AutoScalingGroupName: 'web-asg',
        AutoScalingGroupARN: GROUP_ARN,
        MinSize: 1,
        MaxSize: 4,
        DesiredCapacity: 2,
        DefaultCooldown: 300,
        AvailabilityZones: ['us-west-2a', 'us-west-2b'],
        VPCZoneIdentifier: 'subnet-111,subnet-222',
        HealthCheckType: 'EC2',
        HealthCheckGracePeriod: 60,
        CreatedTime: new Date('2026-10-01T12:00:00.000Z'),
        LaunchConfigurationName: 'web-lc',
        Instances: [
            {
                InstanceId: 'i-001',
                InstanceType: 't3.micro',
                AvailabilityZone: 'us-west-2a',
                LifecycleState: 'InService',
                HealthStatus: 'Healthy',
                ProtectedFromScaleIn: false,
            },
        ],
        TargetGroupARNs: ['arn:aws:elasticloadbalancing:us-west-2:000000000000:targetgroup/web/abc'],
        LoadBalancerNames: [],
        SuspendedProcesses: [{ProcessName: 'AZRebalance'}],
        TerminationPolicies: ['Default'],
        Tags: [{Key: 'env', Value: 'dev', PropagateAtLaunch: true}],
        ...overrides,
    }
}

interface StubHandlers {
    groups?: (cmd: DescribeAutoScalingGroupsCommand) => {AutoScalingGroups?: AutoScalingGroup[]; NextToken?: string}
    activities?: (cmd: DescribeScalingActivitiesCommand) => {Activities?: Activity[]; NextToken?: string}
    policies?: (cmd: DescribePoliciesCommand) => {ScalingPolicies?: ScalingPolicy[]; NextToken?: string}
    create?: (cmd: CreateAutoScalingGroupCommand) => void
    update?: (cmd: UpdateAutoScalingGroupCommand) => void
    del?: (cmd: DeleteAutoScalingGroupCommand) => void
}

function stubAutoScaling(handlers: StubHandlers = {}): {client: AutoScalingClient; sent: unknown[]} {
    const sent: unknown[] = []
    const client = {
        send: async (cmd: unknown) => {
            sent.push(cmd)
            if (cmd instanceof DescribeAutoScalingGroupsCommand) {
                if (handlers.groups) return handlers.groups(cmd)
                const requested = cmd.input.AutoScalingGroupNames
                const all = [sampleGroup()]
                return {
                    AutoScalingGroups: requested ? all.filter((g) => requested.includes(g.AutoScalingGroupName!)) : all,
                }
            }
            if (cmd instanceof DescribeScalingActivitiesCommand) {
                return handlers.activities ? handlers.activities(cmd) : {Activities: []}
            }
            if (cmd instanceof DescribePoliciesCommand) {
                return handlers.policies ? handlers.policies(cmd) : {ScalingPolicies: []}
            }
            if (cmd instanceof CreateAutoScalingGroupCommand) {
                handlers.create?.(cmd)
                return {}
            }
            if (cmd instanceof UpdateAutoScalingGroupCommand) {
                handlers.update?.(cmd)
                return {}
            }
            if (cmd instanceof DeleteAutoScalingGroupCommand) {
                handlers.del?.(cmd)
                return {}
            }
            throw new Error(`unexpected command: ${(cmd as {constructor?: {name?: string}})?.constructor?.name}`)
        },
    } as unknown as AutoScalingClient
    return {client, sent}
}

describe('AwsAutoScalingAdapter', () => {
    test('identifies itself as the AWS autoscaling adapter', () => {
        const adapter = new AwsAutoScalingAdapter(stubAutoScaling().client)
        expect(adapter.cloud).toBe('aws')
        expect(adapter.service).toBe('autoscaling')
        expect(adapter.schema().displayName).toBe('EC2 Auto Scaling')
        expect(adapter.schema().actions).toEqual(['list', 'create', 'update', 'inspect', 'delete'])
        expect(adapter.schema().updateFields?.map((field) => ({name: field.name, valuePath: field.valuePath}))).toEqual([
            {name: 'minSize', valuePath: 'metadata.minSize'},
            {name: 'maxSize', valuePath: 'metadata.maxSize'},
            {name: 'desiredCapacity', valuePath: 'metadata.desiredCapacity'},
        ])
        for (const field of adapter.schema().updateFields ?? []) {
            expect(field.validation).toBe(autoScalingValidations.capacity)
        }
        for (const name of ['minSize', 'maxSize', 'desiredCapacity']) {
            expect(adapter.schema().fields.find((field) => field.name === name)?.validation).toBe(
                autoScalingValidations.capacity,
            )
        }
    })

    test('lists groups and normalizes capacities, launch source, zones, instances, and tags', async () => {
        const {client} = stubAutoScaling()
        const [resource] = await new AwsAutoScalingAdapter(client, 'us-east-1').list()

        expect(resource).toMatchObject({
            id: idFor('web-asg'),
            name: 'web-asg',
            cloud: 'aws',
            service: 'autoscaling',
            type: 'auto-scaling-group',
            region: 'us-west-2',
            createdAt: '2026-10-01T12:00:00.000Z',
            metadata: {
                arn: GROUP_ARN,
                minSize: 1,
                maxSize: 4,
                desiredCapacity: 2,
                defaultCooldown: 300,
                healthCheckType: 'EC2',
                healthCheckGracePeriod: 60,
                launchSource: 'web-lc',
                launchConfigurationName: 'web-lc',
                availabilityZones: ['us-west-2a', 'us-west-2b'],
                vpcZoneIdentifier: 'subnet-111,subnet-222',
                subnetIds: ['subnet-111', 'subnet-222'],
                instanceCount: 1,
                suspendedProcesses: ['AZRebalance'],
                tags: [{key: 'env', value: 'dev', propagateAtLaunch: true}],
            },
        })
    })

    test('paginates DescribeAutoScalingGroups and filters by search term', async () => {
        const {client} = stubAutoScaling({
            groups: (cmd) =>
                cmd.input.NextToken
                    ? {
                          AutoScalingGroups: [
                              sampleGroup({
                                  AutoScalingGroupName: 'worker-asg',
                                  LaunchConfigurationName: undefined,
                                  LaunchTemplate: {LaunchTemplateName: 'worker-lt', Version: '2'},
                              }),
                          ],
                      }
                    : {
                          AutoScalingGroups: [sampleGroup()],
                          NextToken: 'page-2',
                      },
        })

        const adapter = new AwsAutoScalingAdapter(client)
        const all = await adapter.list()
        expect(all.map((g) => g.name)).toEqual(['web-asg', 'worker-asg'])
        expect(all[1]?.metadata.launchSource).toBe('worker-lt (2)')

        const filtered = await adapter.list({search: 'worker-lt'})
        expect(filtered.map((g) => g.name)).toEqual(['worker-asg'])
    })

    test('refuses a runtime that repeats pagination tokens', async () => {
        const {client} = stubAutoScaling({
            groups: () => ({AutoScalingGroups: [sampleGroup()], NextToken: 'same-token'}),
        })
        await expect(new AwsAutoScalingAdapter(client).list()).rejects.toBeInstanceOf(RuntimeError)
    })

    test('get enriches resource with paginated scaling activities and scaling policies, or returns null when missing', async () => {
        const {client} = stubAutoScaling({
            activities: (cmd) =>
                cmd.input.NextToken
                    ? {
                          Activities: [
                              {
                                  ActivityId: 'act-2',
                                  AutoScalingGroupName: 'web-asg',
                                  Cause: 'At 2026-10-01 a second instance was started',
                                  Description: 'Launching a new EC2 instance: i-002',
                                  StatusCode: 'Successful',
                                  Progress: 100,
                                  StartTime: new Date('2026-10-01T12:01:05.000Z'),
                                  EndTime: new Date('2026-10-01T12:01:10.000Z'),
                              },
                          ],
                      }
                    : {
                          Activities: [
                              {
                                  ActivityId: 'act-1',
                                  AutoScalingGroupName: 'web-asg',
                                  Cause: 'At 2026-10-01 an instance was started',
                                  Description: 'Launching a new EC2 instance: i-001',
                                  StatusCode: 'Successful',
                                  Progress: 100,
                                  StartTime: new Date('2026-10-01T12:00:05.000Z'),
                                  EndTime: new Date('2026-10-01T12:00:10.000Z'),
                              },
                          ],
                          NextToken: 'act-page-2',
                      },
            policies: (cmd) =>
                cmd.input.NextToken
                    ? {
                          ScalingPolicies: [
                              {
                                  PolicyName: 'scale-in',
                                  PolicyARN: 'arn:aws:autoscaling:us-west-2:000000000000:scalingPolicy:2:autoScalingGroupName/web-asg:policyName/scale-in',
                                  PolicyType: 'SimpleScaling',
                                  AdjustmentType: 'ChangeInCapacity',
                                  ScalingAdjustment: -1,
                                  Cooldown: 60,
                                  Enabled: true,
                              },
                          ],
                      }
                    : {
                          ScalingPolicies: [
                              {
                                  PolicyName: 'scale-out',
                                  PolicyARN: 'arn:aws:autoscaling:us-west-2:000000000000:scalingPolicy:1:autoScalingGroupName/web-asg:policyName/scale-out',
                                  PolicyType: 'SimpleScaling',
                                  AdjustmentType: 'ChangeInCapacity',
                                  ScalingAdjustment: 1,
                                  Cooldown: 60,
                                  Enabled: true,
                              },
                          ],
                          NextToken: 'pol-page-2',
                      },
        })

        const adapter = new AwsAutoScalingAdapter(client)
        const found = await adapter.get(idFor('web-asg'))
        expect(found?.metadata.scalingActivities).toEqual([
            {
                activityId: 'act-1',
                statusCode: 'Successful',
                progress: 100,
                description: 'Launching a new EC2 instance: i-001',
                cause: 'At 2026-10-01 an instance was started',
                statusMessage: null,
                startTime: '2026-10-01T12:00:05.000Z',
                endTime: '2026-10-01T12:00:10.000Z',
            },
            {
                activityId: 'act-2',
                statusCode: 'Successful',
                progress: 100,
                description: 'Launching a new EC2 instance: i-002',
                cause: 'At 2026-10-01 a second instance was started',
                statusMessage: null,
                startTime: '2026-10-01T12:01:05.000Z',
                endTime: '2026-10-01T12:01:10.000Z',
            },
        ])
        expect((found?.metadata.scalingPolicies as Array<{policyName: string}>).map((p) => p.policyName)).toEqual([
            'scale-out',
            'scale-in',
        ])
        expect(await adapter.get(idFor('missing-asg'))).toBeNull()
    })

    test('creates a group with launch configuration, capacity bounds, zones, and subnets', async () => {
        const {client, sent} = stubAutoScaling()
        const resource = await new AwsAutoScalingAdapter(client).create({
            values: {
                autoScalingGroupName: 'web-asg',
                minSize: '1',
                maxSize: '4',
                desiredCapacity: '2',
                launchConfigurationName: 'web-lc',
                availabilityZones: 'us-west-2a, us-west-2b',
                vpcZoneIdentifier: 'subnet-111, subnet-222',
            },
        })

        const createCmd = sent.find((cmd): cmd is CreateAutoScalingGroupCommand => cmd instanceof CreateAutoScalingGroupCommand)
        expect(createCmd?.input).toEqual({
            AutoScalingGroupName: 'web-asg',
            MinSize: 1,
            MaxSize: 4,
            DesiredCapacity: 2,
            LaunchConfigurationName: 'web-lc',
            AvailabilityZones: ['us-west-2a', 'us-west-2b'],
            VPCZoneIdentifier: 'subnet-111,subnet-222',
        })
        expect(resource.id).toBe(idFor('web-asg'))
        expect(resource.name).toBe('web-asg')
    })

    test('creates a group with a launch template specification or instance ID', async () => {
        const {client, sent} = stubAutoScaling()
        const adapter = new AwsAutoScalingAdapter(client)

        await adapter.create({
            values: {
                autoScalingGroupName: 'lt-asg',
                minSize: '0',
                maxSize: '2',
                launchTemplateId: 'lt-1234',
                launchTemplateVersion: '$Latest',
            },
        })
        await adapter.create({
            values: {
                autoScalingGroupName: 'inst-asg',
                minSize: '1',
                maxSize: '1',
                instanceId: 'i-abc123',
            },
        })

        const creates = sent.filter((cmd): cmd is CreateAutoScalingGroupCommand => cmd instanceof CreateAutoScalingGroupCommand)
        expect(creates[0]?.input.LaunchTemplate).toEqual({LaunchTemplateId: 'lt-1234', Version: '$Latest'})
        expect(creates[1]?.input.InstanceId).toBe('i-abc123')
    })

    test('rejects invalid create inputs before calling the runtime', async () => {
        const {client, sent} = stubAutoScaling()
        const adapter = new AwsAutoScalingAdapter(client)

        await expect(
            adapter.create({values: {autoScalingGroupName: '', minSize: '1', maxSize: '2', launchConfigurationName: 'lc'}}),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({values: {autoScalingGroupName: 'asg', minSize: '3', maxSize: '1', launchConfigurationName: 'lc'}}),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {autoScalingGroupName: 'asg', minSize: '1', maxSize: '2', desiredCapacity: '5', launchConfigurationName: 'lc'},
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({values: {autoScalingGroupName: 'asg', minSize: '1', maxSize: '2'}}),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {
                    autoScalingGroupName: 'asg',
                    minSize: '1',
                    maxSize: '2',
                    launchConfigurationName: 'lc',
                    launchTemplateId: 'lt-1',
                },
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {
                    autoScalingGroupName: 'asg',
                    minSize: '1',
                    maxSize: '2',
                    launchConfigurationName: 'lc',
                    launchTemplateVersion: '1',
                },
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {
                    autoScalingGroupName: 'asg',
                    minSize: '2147483648',
                    maxSize: '2147483648',
                    launchConfigurationName: 'lc',
                },
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {
                    autoScalingGroupName: 'asg',
                    minSize: '0',
                    maxSize: '2147483648',
                    launchConfigurationName: 'lc',
                },
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        await expect(
            adapter.create({
                values: {
                    autoScalingGroupName: 'asg',
                    minSize: '0',
                    maxSize: '1',
                    desiredCapacity: '2147483648',
                    launchConfigurationName: 'lc',
                },
            }),
        ).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toHaveLength(0)
    })

    test('accepts 32-bit int max capacity and enforces bounds in schema validation patterns', async () => {
        const {client, sent} = stubAutoScaling()
        const adapter = new AwsAutoScalingAdapter(client)

        await adapter.create({
            values: {
                autoScalingGroupName: 'max-cap-asg',
                minSize: '0',
                maxSize: '2147483647',
                desiredCapacity: '2147483647',
                launchConfigurationName: 'lc',
            },
        })
        const createCmd = sent.find((cmd): cmd is CreateAutoScalingGroupCommand => cmd instanceof CreateAutoScalingGroupCommand)
        expect(createCmd?.input.MaxSize).toBe(2_147_483_647)
        expect(createCmd?.input.DesiredCapacity).toBe(2_147_483_647)

        const schema = adapter.schema()
        for (const fieldName of ['minSize', 'maxSize', 'desiredCapacity']) {
            const pattern = new RegExp(schema.fields.find((f) => f.name === fieldName)!.validation!.pattern!)
            expect(pattern.test('0')).toBe(true)
            expect(pattern.test('1')).toBe(true)
            expect(pattern.test('999999999')).toBe(true)
            expect(pattern.test('2147483647')).toBe(true)
            expect(pattern.test('2147483648')).toBe(false)
            expect(pattern.test('9999999999')).toBe(false)
            expect(pattern.test('01')).toBe(false)
            expect(pattern.test('-1')).toBe(false)
        }
    })

    test('updates capacity fields partially or together and returns the refreshed group', async () => {
        let current = sampleGroup({MinSize: 1, MaxSize: 4, DesiredCapacity: 2})
        const {client, sent} = stubAutoScaling({
            groups: (cmd) => {
                const requested = cmd.input.AutoScalingGroupNames
                if (requested && !requested.includes(current.AutoScalingGroupName!)) return {AutoScalingGroups: []}
                return {AutoScalingGroups: [current]}
            },
            update: (cmd) => {
                current = {
                    ...current,
                    ...(cmd.input.MinSize !== undefined ? {MinSize: cmd.input.MinSize} : {}),
                    ...(cmd.input.MaxSize !== undefined ? {MaxSize: cmd.input.MaxSize} : {}),
                    ...(cmd.input.DesiredCapacity !== undefined ? {DesiredCapacity: cmd.input.DesiredCapacity} : {}),
                }
            },
            policies: () => ({
                ScalingPolicies: [{PolicyName: 'scale-out', PolicyType: 'SimpleScaling'}],
            }),
        })

        const adapter = new AwsAutoScalingAdapter(client)
        const partial = await adapter.update(idFor('web-asg'), {values: {desiredCapacity: '3'}})
        const partialCmd = sent.find((cmd): cmd is UpdateAutoScalingGroupCommand => cmd instanceof UpdateAutoScalingGroupCommand)
        expect(partialCmd?.input).toEqual({AutoScalingGroupName: 'web-asg', DesiredCapacity: 3})
        expect(partial.metadata.minSize).toBe(1)
        expect(partial.metadata.maxSize).toBe(4)
        expect(partial.metadata.desiredCapacity).toBe(3)
        expect((partial.metadata.scalingPolicies as Array<{policyName: string}>).map((p) => p.policyName)).toEqual(['scale-out'])

        const full = await adapter.update(idFor('web-asg'), {
            values: {minSize: '2', maxSize: '6', desiredCapacity: '4'},
        })
        const updates = sent.filter((cmd): cmd is UpdateAutoScalingGroupCommand => cmd instanceof UpdateAutoScalingGroupCommand)
        expect(updates[1]?.input).toEqual({
            AutoScalingGroupName: 'web-asg',
            MinSize: 2,
            MaxSize: 6,
            DesiredCapacity: 4,
        })
        expect(full.metadata.minSize).toBe(2)
        expect(full.metadata.maxSize).toBe(6)
        expect(full.metadata.desiredCapacity).toBe(4)
    })

    test('validates capacity updates against existing bounds and rejects empty, invalid, overflow, and missing groups', async () => {
        const {client, sent} = stubAutoScaling({
            groups: (cmd) => {
                const requested = cmd.input.AutoScalingGroupNames
                if (requested?.includes('web-asg')) {
                    return {AutoScalingGroups: [sampleGroup({MinSize: 2, MaxSize: 5, DesiredCapacity: 3})]}
                }
                return {AutoScalingGroups: []}
            },
        })
        const adapter = new AwsAutoScalingAdapter(client)

        await expect(adapter.update(idFor('web-asg'), {values: {}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update(idFor('web-asg'), {values: {minSize: '  '}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update(idFor('web-asg'), {values: {maxSize: '2147483648'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update(idFor('web-asg'), {values: {desiredCapacity: '-1'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update('', {values: {maxSize: '4'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update('Lg==', {values: {maxSize: '4'}})).rejects.toBeInstanceOf(ValidationError)
        expect(sent).toHaveLength(0)

        await expect(adapter.update(idFor('web-asg'), {values: {maxSize: '1'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update(idFor('web-asg'), {values: {desiredCapacity: '6'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update(idFor('web-asg'), {values: {desiredCapacity: '1'}})).rejects.toBeInstanceOf(ValidationError)
        expect(sent.filter((cmd) => cmd instanceof UpdateAutoScalingGroupCommand)).toHaveLength(0)

        await adapter.update(idFor('web-asg'), {values: {maxSize: '2'}})
        await adapter.update(idFor('web-asg'), {values: {minSize: '4'}})
        const boundUpdates = sent
            .filter((cmd): cmd is UpdateAutoScalingGroupCommand => cmd instanceof UpdateAutoScalingGroupCommand)
            .map((cmd) => cmd.input)
        expect(boundUpdates).toEqual([
            {AutoScalingGroupName: 'web-asg', MaxSize: 2},
            {AutoScalingGroupName: 'web-asg', MinSize: 4},
        ])

        await expect(adapter.update(idFor('missing-asg'), {values: {maxSize: '4'}})).rejects.toBeInstanceOf(NotFoundError)

        let describeCalls = 0
        const vanishedStub = stubAutoScaling({
            groups: () => {
                describeCalls += 1
                return describeCalls === 1 ? {AutoScalingGroups: [sampleGroup()]} : {AutoScalingGroups: []}
            },
        })
        await expect(new AwsAutoScalingAdapter(vanishedStub.client).update(idFor('web-asg'), {values: {maxSize: '6'}})).rejects.toBeInstanceOf(RuntimeError)
    })

    test('deletes a group, maps missing ValidationError to NotFoundError, and lets conflict errors propagate', async () => {
        const {client, sent} = stubAutoScaling()
        await new AwsAutoScalingAdapter(client).delete(idFor('web-asg'))
        expect((sent[0] as DeleteAutoScalingGroupCommand).input).toEqual({AutoScalingGroupName: 'web-asg'})

        const missingStub = stubAutoScaling({
            del: () => {
                throw Object.assign(new Error("Auto Scaling group 'nope' not found."), {
                    name: 'ValidationError',
                    $metadata: {httpStatusCode: 400},
                })
            },
        })
        await expect(new AwsAutoScalingAdapter(missingStub.client).delete(idFor('nope'))).rejects.toBeInstanceOf(NotFoundError)

        const conflictStub = stubAutoScaling({
            del: () => {
                throw Object.assign(new Error('You cannot delete an AutoScalingGroup while there are instances'), {
                    name: 'ResourceInUseFault',
                    $metadata: {httpStatusCode: 400},
                })
            },
        })
        await expect(new AwsAutoScalingAdapter(conflictStub.client).delete(idFor('web-asg'))).rejects.toThrow(/instances/)
    })

    test('uses reversible path-safe IDs for dot and slash group names while preserving display names', async () => {
        const store = new Map<string, AutoScalingGroup>()
        const {client, sent} = stubAutoScaling({
            create: (cmd) => {
                const name = cmd.input.AutoScalingGroupName!
                store.set(name, sampleGroup({AutoScalingGroupName: name, MinSize: cmd.input.MinSize, MaxSize: cmd.input.MaxSize, DesiredCapacity: cmd.input.DesiredCapacity ?? cmd.input.MinSize}))
            },
            update: (cmd) => {
                const name = cmd.input.AutoScalingGroupName!
                const existing = store.get(name)
                if (!existing) return
                store.set(name, {
                    ...existing,
                    ...(cmd.input.MinSize !== undefined ? {MinSize: cmd.input.MinSize} : {}),
                    ...(cmd.input.MaxSize !== undefined ? {MaxSize: cmd.input.MaxSize} : {}),
                    ...(cmd.input.DesiredCapacity !== undefined ? {DesiredCapacity: cmd.input.DesiredCapacity} : {}),
                })
            },
            groups: (cmd) => {
                const requested = cmd.input.AutoScalingGroupNames
                if (!requested) return {AutoScalingGroups: [...store.values()]}
                return {AutoScalingGroups: requested.map((n) => store.get(n)).filter((g): g is AutoScalingGroup => Boolean(g))}
            },
            del: (cmd) => {
                store.delete(cmd.input.AutoScalingGroupName!)
            },
        })

        const adapter = new AwsAutoScalingAdapter(client)
        for (const name of ['.', '..', 'team/web.asg']) {
            const created = await adapter.create({
                values: {autoScalingGroupName: name, minSize: '1', maxSize: '2', launchConfigurationName: 'web-lc'},
            })
            expect(created.name).toBe(name)
            expect(created.id).toBe(idFor(name))
            expect(created.id).not.toContain('.')
            expect(created.id).not.toContain('/')

            const fetched = await adapter.get(created.id)
            expect(fetched?.name).toBe(name)
            expect(fetched?.id).toBe(created.id)

            const updated = await adapter.update(created.id, {values: {maxSize: '5', desiredCapacity: '3'}})
            expect(updated.name).toBe(name)
            expect(updated.id).toBe(created.id)
            expect(updated.metadata.maxSize).toBe(5)
            expect(updated.metadata.desiredCapacity).toBe(3)

            await adapter.delete(created.id)
            expect(await adapter.get(created.id)).toBeNull()
        }

        const beforeInvalid = sent.length
        await expect(adapter.get('')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.get('Lg==')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.delete('bad!id')).rejects.toBeInstanceOf(ValidationError)
        expect(sent.length).toBe(beforeInvalid)
    })

    test('health runs a minimal DescribeAutoScalingGroups call', async () => {
        const {client, sent} = stubAutoScaling()
        await new AwsAutoScalingAdapter(client).health()
        expect((sent[0] as DescribeAutoScalingGroupsCommand).input).toEqual({MaxRecords: 1})
    })
})

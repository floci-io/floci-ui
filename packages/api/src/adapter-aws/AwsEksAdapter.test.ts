import {describe, expect, test} from 'bun:test'
import {AwsEksAdapter} from './AwsEksAdapter'
import {ValidationError} from '../cloud-spi/errors'
import type {CreateEksClusterInput} from '../services/eks'

function fakeEksService() {
    return {
        listClusters: async () => [],
        describeCluster: async () => ({name: 'cluster-a', tags: {}}),
        listNodegroups: async (clusterName: string) => [{
            name: 'workers', clusterName, arn: 'arn:aws:eks:us-east-1:000000000000:nodegroup/cluster-a/workers/id',
            status: 'ACTIVE', version: '1.30', releaseVersion: '1.30.0-20260801',
            instanceTypes: ['t3.medium'], subnets: ['subnet-a'], nodeRole: 'arn:aws:iam::000000000000:role/workers',
            scalingConfig: {minSize: 1, desiredSize: 2, maxSize: 3}, labels: {workload: 'api'}, tags: {team: 'platform'},
        }],
        createNodegroup: async (clusterName: string, input: unknown) => ({
            name: (input as {name: string}).name, clusterName, instanceTypes: [], subnets: [], labels: {}, tags: {},
        }),
        deleteNodegroup: async () => ({name: 'workers', clusterName: 'cluster-a', instanceTypes: [], subnets: [], labels: {}, tags: {}}),
        listFargateProfiles: async (clusterName: string) => [{
            name: 'default', clusterName, arn: 'arn:aws:eks:us-east-1:000000000000:fargateprofile/cluster-a/default/id',
            status: 'ACTIVE', podExecutionRoleArn: 'arn:aws:iam::000000000000:role/fargate', subnets: ['subnet-a'],
            selectors: [{namespace: 'default', labels: {app: 'api'}}], tags: {team: 'platform'},
        }],
        createFargateProfile: async (clusterName: string, input: unknown) => ({
            name: (input as {name: string}).name, clusterName, subnets: [], selectors: [], tags: {},
        }),
        deleteFargateProfile: async () => ({name: 'default', clusterName: 'cluster-a', subnets: [], selectors: [], tags: {}}),
        createCluster: async (input: CreateEksClusterInput) => ({
            name: input.name, arn: `arn:aws:eks:us-east-1:000000000000:cluster/${input.name}`,
            status: 'CREATING', version: input.version ?? '1.29', roleArn: input.roleArn, tags: {},
        }),
        deleteCluster: async () => {},
    }
}

const ROLE = 'arn:aws:iam::000000000000:role/eks-cluster'

describe('AwsEksAdapter', () => {
    test('reports the cluster Region from its ARN', async () => {
        const adapter = new AwsEksAdapter({
            ...fakeEksService(),
            describeCluster: async () => ({
                name: 'cluster-a', arn: 'arn:aws:eks:eu-central-1:000000000000:cluster/cluster-a', tags: {},
            }),
        })

        await expect(adapter.get('cluster-a')).resolves.toEqual(expect.objectContaining({region: 'eu-central-1'}))
    })

    test('leaves the Region empty when the cluster has no ARN', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.get('cluster-a')).resolves.toEqual(expect.objectContaining({region: null}))
    })

    test('maps EKS nodegroups through the provider-neutral contract', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.listKubernetesNodegroups('cluster-a')).resolves.toEqual([expect.objectContaining({
            id: 'workers',
            clusterId: 'cluster-a',
            capacityType: null,
            scalingConfig: {minSize: 1, desiredSize: 2, maxSize: 3},
        })])
    })

    test('validates nodegroup input before calling the runtime', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.createKubernetesNodegroup('cluster-a', {
            name: 'workers', nodeRole: '', subnets: ['subnet-a'],
        })).rejects.toThrow('Node role ARN is required')
    })

    test('maps EKS Fargate profiles through the provider-neutral contract', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.listKubernetesFargateProfiles('cluster-a')).resolves.toEqual([expect.objectContaining({
            id: 'default',
            clusterId: 'cluster-a',
            selectors: [{namespace: 'default', labels: {app: 'api'}}],
        })])
    })

    test('validates that a Fargate profile has a selector namespace', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.createKubernetesFargateProfile('cluster-a', {
            name: 'default', podExecutionRoleArn: 'arn:aws:iam::000000000000:role/fargate', selectors: [],
        })).rejects.toThrow('At least one selector namespace is required')
    })

    test('creates a cluster with its name, version, role and subnets', async () => {
        const sent: CreateEksClusterInput[] = []
        const service = fakeEksService()
        const adapter = new AwsEksAdapter({
            ...service,
            createCluster: async (input: CreateEksClusterInput) => {
                sent.push(input)
                return service.createCluster(input)
            },
        })

        const created = await adapter.create({
            values: {clusterName: ' web ', version: '1.30', roleArn: ` ${ROLE} `, subnetIds: 'subnet-0a1, subnet-0b2, subnet-0a1'},
        })

        expect(sent).toEqual([{name: 'web', roleArn: ROLE, subnetIds: ['subnet-0a1', 'subnet-0b2'], version: '1.30'}])
        expect(created).toMatchObject({id: 'web', name: 'web', status: 'CREATING', version: '1.30', region: 'us-east-1'})
    })

    test('leaves the version to the runtime when none is given', async () => {
        const sent: CreateEksClusterInput[] = []
        const service = fakeEksService()
        const adapter = new AwsEksAdapter({
            ...service,
            createCluster: async (input: CreateEksClusterInput) => {
                sent.push(input)
                return service.createCluster(input)
            },
        })

        await adapter.create({values: {clusterName: 'web', version: '', roleArn: ROLE, subnetIds: ['subnet-0a1']}})

        expect(sent[0]).toEqual({name: 'web', roleArn: ROLE, subnetIds: ['subnet-0a1']})
    })

    test('rejects a version that is not a string instead of dropping it', async () => {
        const adapter = new AwsEksAdapter(fakeEksService())

        await expect(adapter.create({values: {clusterName: 'web', version: 1.3, roleArn: ROLE, subnetIds: ['subnet-0a1']}}))
            .rejects.toThrow('version must be a string')
    })

    test('rejects invalid cluster input before calling the runtime', async () => {
        let calls = 0
        const adapter = new AwsEksAdapter({
            ...fakeEksService(),
            createCluster: async () => {
                calls += 1
                throw new Error('must not be called')
            },
        })
        const invalid = [
            {roleArn: ROLE, subnetIds: 'subnet-0a1'},
            {clusterName: '-web', roleArn: ROLE, subnetIds: 'subnet-0a1'},
            {clusterName: 'a'.repeat(101), roleArn: ROLE, subnetIds: 'subnet-0a1'},
            {clusterName: 'web', subnetIds: 'subnet-0a1'},
            {clusterName: 'web', roleArn: 'eks-cluster', subnetIds: 'subnet-0a1'},
            {clusterName: 'web', roleArn: ROLE},
            {clusterName: 'web', roleArn: ROLE, subnetIds: ' , '},
            {clusterName: 'web', roleArn: ROLE, subnetIds: 'vpc-0a1'},
            {clusterName: 'web', roleArn: ROLE, subnetIds: 'subnet-0a1', version: 'latest'},
        ]

        for (const values of invalid) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toBe(0)
    })

    test('deletes a cluster by name', async () => {
        const deleted: string[] = []
        const adapter = new AwsEksAdapter({
            ...fakeEksService(),
            deleteCluster: async (name: string) => {
                deleted.push(name)
            },
        })

        await adapter.delete('web')

        expect(deleted).toEqual(['web'])
    })

    test('propagates a runtime refusal to delete', async () => {
        const refusal = Object.assign(new Error('Cluster has nodegroups attached'), {
            name: 'ResourceInUseException',
            $metadata: {httpStatusCode: 409},
        })
        const adapter = new AwsEksAdapter({
            ...fakeEksService(),
            deleteCluster: async () => {
                throw refusal
            },
        })

        await expect(adapter.delete('web')).rejects.toBe(refusal)
    })

    test('advertises list, create, inspect and delete', () => {
        const schema = new AwsEksAdapter(fakeEksService()).schema()
        expect(schema.actions).toEqual(['list', 'create', 'inspect', 'delete'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name).sort()).toEqual([...schema.actions].sort())
    })
})

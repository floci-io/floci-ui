import {awsEksSchema} from '../cloud-spi/eksSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateKubernetesFargateProfileInput,
    CreateKubernetesNodegroupInput,
    CreateResourceInput,
    KubernetesFargateProfile,
    KubernetesNodegroup,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {ValidationError} from '../cloud-spi/errors'
import {eksService, type EksCluster, type EksFargateProfile, type EksNodegroup} from '../services/eks'
import {regionFromArn} from './arnRegion'

type EksServiceShape = Pick<
    typeof eksService,
    | 'listClusters'
    | 'describeCluster'
    | 'createCluster'
    | 'deleteCluster'
    | 'listNodegroups'
    | 'createNodegroup'
    | 'deleteNodegroup'
    | 'listFargateProfiles'
    | 'createFargateProfile'
    | 'deleteFargateProfile'
>

export class AwsEksAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'k8s' as const

    constructor(private readonly eks: EksServiceShape = eksService) {}

    schema(): ServiceSchema {
        return awsEksSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const clusters = await this.eks.listClusters()
        return filterBySearch(clusters.map(toResource), query.search)
    }

    async get(id: string): Promise<CloudResource | null> {
        try {
            return toResource(await this.eks.describeCluster(id))
        } catch (error) {
            if (hasHttpStatus(error, 404)) return null
            throw error
        }
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const name = clusterNameOf(values.clusterName ?? values.name)
        const roleArn = roleArnOf(values.roleArn)
        const subnetIds = subnetIdsOf(values.subnetIds)
        const version = versionOf(values.version)
        return toResource(await this.eks.createCluster({name, roleArn, subnetIds, ...(version ? {version} : {})}))
    }

    async delete(id: string): Promise<void> {
        await this.eks.deleteCluster(clusterNameOf(id))
    }

    async listKubernetesNodegroups(clusterId: string): Promise<KubernetesNodegroup[]> {
        return (await this.eks.listNodegroups(clusterId)).map(toNodegroup)
    }

    async createKubernetesNodegroup(
        clusterId: string,
        input: CreateKubernetesNodegroupInput,
    ): Promise<KubernetesNodegroup> {
        validateNodegroupInput(input)
        return toNodegroup(await this.eks.createNodegroup(clusterId, input))
    }

    async deleteKubernetesNodegroup(clusterId: string, nodegroupId: string): Promise<void> {
        await this.eks.deleteNodegroup(clusterId, nodegroupId)
    }

    async listKubernetesFargateProfiles(clusterId: string): Promise<KubernetesFargateProfile[]> {
        return (await this.eks.listFargateProfiles(clusterId)).map(toFargateProfile)
    }

    async createKubernetesFargateProfile(
        clusterId: string,
        input: CreateKubernetesFargateProfileInput,
    ): Promise<KubernetesFargateProfile> {
        validateFargateProfileInput(input)
        return toFargateProfile(await this.eks.createFargateProfile(clusterId, input))
    }

    async deleteKubernetesFargateProfile(clusterId: string, profileId: string): Promise<void> {
        await this.eks.deleteFargateProfile(clusterId, profileId)
    }
}

function toResource(cluster: EksCluster): CloudResource {
    return {
        id: cluster.name,
        name: cluster.name,
        cloud: 'aws',
        service: 'k8s',
        type: 'cluster',
        region: regionFromArn(cluster.arn),
        createdAt: cluster.createdAt ?? null,
        status: cluster.status ?? null,
        version: cluster.version ?? null,
        metadata: {
            arn: cluster.arn,
            endpoint: cluster.endpoint,
            roleArn: cluster.roleArn,
            platformVersion: cluster.platformVersion,
            nodegroupCount: cluster.nodegroupCount ?? 0,
            fargateProfileCount: cluster.fargateProfileCount ?? 0,
            resourcesVpcConfig: cluster.resourcesVpcConfig,
            tags: Object.entries(cluster.tags).map(([key, value]) => ({key, value})),
        },
    }
}

const CLUSTER_NAME_PATTERN = /^[0-9A-Za-z][A-Za-z0-9\-_]{0,99}$/
const ROLE_ARN_PATTERN = /^arn:aws[a-z-]*:iam::\d{12}:role\/\S+$/
const SUBNET_ID_PATTERN = /^subnet-[0-9a-f]+$/
const VERSION_PATTERN = /^\d+\.\d+$/

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function clusterNameOf(value: unknown): string {
    const name = text(value)
    if (!CLUSTER_NAME_PATTERN.test(name)) {
        throw new ValidationError('clusterName must be 1-100 letters, numbers, hyphens or underscores, starting with a letter or number')
    }
    return name
}

function roleArnOf(value: unknown): string {
    const arn = text(value)
    if (!ROLE_ARN_PATTERN.test(arn)) {
        throw new ValidationError('roleArn must be an IAM role ARN, such as arn:aws:iam::000000000000:role/eks-cluster')
    }
    return arn
}

function subnetIdsOf(value: unknown): string[] {
    const list = Array.isArray(value) ? value.map(text) : text(value).split(',').map((item) => item.trim())
    const subnets = [...new Set(list.filter(Boolean))]
    if (subnets.length === 0) throw new ValidationError('At least one subnet ID is required')
    const invalid = subnets.find((subnet) => !SUBNET_ID_PATTERN.test(subnet))
    if (invalid) throw new ValidationError(`${invalid} is not a subnet ID`)
    return subnets
}

function versionOf(value: unknown): string | undefined {
    if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new ValidationError('version must be a string such as 1.30')
    }
    const version = text(value)
    if (!version) return undefined
    if (!VERSION_PATTERN.test(version)) throw new ValidationError('version must be a Kubernetes minor version, such as 1.30')
    return version
}

function filterBySearch(resources: CloudResource[], search?: string): CloudResource[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return resources
    return resources.filter((resource) => resource.name.toLowerCase().includes(normalized))
}

function hasHttpStatus(error: unknown, status: number): boolean {
    if (typeof error !== 'object' || error === null) return false
    const metadata = (error as {$metadata?: {httpStatusCode?: number}}).$metadata
    return metadata?.httpStatusCode === status
}

function toNodegroup(nodegroup: EksNodegroup): KubernetesNodegroup {
    return {
        id: nodegroup.name,
        name: nodegroup.name,
        clusterId: nodegroup.clusterName,
        arn: nodegroup.arn ?? null,
        status: nodegroup.status ?? null,
        version: nodegroup.version ?? null,
        releaseVersion: nodegroup.releaseVersion ?? null,
        createdAt: nodegroup.createdAt ?? null,
        modifiedAt: nodegroup.modifiedAt ?? null,
        capacityType: nodegroup.capacityType ?? null,
        instanceTypes: nodegroup.instanceTypes,
        subnets: nodegroup.subnets,
        nodeRole: nodegroup.nodeRole ?? null,
        scalingConfig: nodegroup.scalingConfig ?? null,
        labels: nodegroup.labels,
        tags: nodegroup.tags,
    }
}

function toFargateProfile(profile: EksFargateProfile): KubernetesFargateProfile {
    return {
        id: profile.name,
        name: profile.name,
        clusterId: profile.clusterName,
        arn: profile.arn ?? null,
        status: profile.status ?? null,
        createdAt: profile.createdAt ?? null,
        podExecutionRoleArn: profile.podExecutionRoleArn ?? null,
        subnets: profile.subnets,
        selectors: profile.selectors.map((selector) => ({
            namespace: selector.namespace ?? null,
            labels: selector.labels,
        })),
        tags: profile.tags,
    }
}

function validateNodegroupInput(input: CreateKubernetesNodegroupInput): void {
    if (typeof input.name !== 'string' || !input.name.trim()) throw new ValidationError('Nodegroup name is required')
    if (typeof input.nodeRole !== 'string' || !input.nodeRole.trim()) throw new ValidationError('Node role ARN is required')
    if (!Array.isArray(input.subnets) || input.subnets.length === 0 || input.subnets.some((subnet) => typeof subnet !== 'string' || !subnet.trim())) {
        throw new ValidationError('At least one subnet is required')
    }
}

function validateFargateProfileInput(input: CreateKubernetesFargateProfileInput): void {
    if (typeof input.name !== 'string' || !input.name.trim()) throw new ValidationError('Fargate profile name is required')
    if (typeof input.podExecutionRoleArn !== 'string' || !input.podExecutionRoleArn.trim()) throw new ValidationError('Pod execution role ARN is required')
    if (!Array.isArray(input.selectors) || input.selectors.length === 0 || input.selectors.some((selector) => typeof selector.namespace !== 'string' || !selector.namespace.trim())) {
        throw new ValidationError('At least one selector namespace is required')
    }
}

import {
    CreateFileSystemCommand,
    DeleteFileSystemCommand,
    DescribeAccessPointsCommand,
    DescribeFileSystemsCommand,
    DescribeMountTargetsCommand,
    type AccessPointDescription,
    type EFSClient,
    type FileSystemDescription,
    type MountTargetDescription,
} from '@aws-sdk/client-efs'
import {AWS_EFS_PERFORMANCE_MODES, AWS_EFS_THROUGHPUT_MODES, awsEfsSchema} from '../cloud-spi/fileStorageSchema'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * Elastic File System through Floci core, which serves the REST JSON API under
 * `/2015-02-01/`. Verified against `floci/floci:latest-compat`:
 *
 *   DescribeFileSystems, CreateFileSystem, DeleteFileSystem
 *   DescribeMountTargets, DescribeAccessPoints
 *
 * A missing file system answers `FileSystemNotFound`, and deleting one that still
 * has mount targets answers `FileSystemInUse`, which reaches the console as a
 * conflict. Mount targets and access points are read, not managed, here.
 */

/** Bound on marker hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

export class AwsEfsAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'filestorage' as const

    constructor(private readonly efs: EFSClient) {}

    schema(): ServiceSchema {
        return awsEfsSchema()
    }

    descriptorOverride(): {displayName: string} {
        return {displayName: 'EFS'}
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const resources = (await this.listFileSystems()).map((fileSystem) => fileSystemResource(fileSystem))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const fileSystem = await this.loadFileSystem(id)
        if (!fileSystem) return null
        const [mountTargets, accessPoints] = await Promise.all([this.listMountTargets(id), this.listAccessPoints(id)])
        const resource = fileSystemResource(fileSystem)
        return {
            ...resource,
            metadata: {
                ...resource.metadata,
                mountTargets: mountTargets.map(mountTargetView),
                accessPoints: accessPoints.map(accessPointView),
            },
        }
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = stringValue(input.values.name)
        if (name.length > 256) throw new ValidationError('name must be at most 256 characters')
        const performanceMode = optionalOneOf(input.values.performanceMode, AWS_EFS_PERFORMANCE_MODES, 'performanceMode')
        const throughputMode = optionalOneOf(input.values.throughputMode, AWS_EFS_THROUGHPUT_MODES, 'throughputMode')
        if (performanceMode === 'maxIO' && throughputMode === 'elastic') throw new ValidationError('Max I/O performance mode does not support Elastic throughput')
        const encrypted = optionalOneOf(input.values.encrypted, ['true', 'false'], 'encrypted')

        const created = await this.efs.send(new CreateFileSystemCommand({
            CreationToken: crypto.randomUUID(),
            PerformanceMode: performanceMode,
            ThroughputMode: throughputMode,
            Encrypted: encrypted === 'true',
            Tags: name ? [{Key: 'Name', Value: name}] : undefined,
        }))
        if (!created.FileSystemId) throw new RuntimeError('EFS did not return the created file system')
        return fileSystemResource(created)
    }

    async delete(id: string): Promise<void> {
        await this.efs.send(new DeleteFileSystemCommand({FileSystemId: id}))
    }

    async health(): Promise<void> {
        await this.efs.send(new DescribeFileSystemsCommand({MaxItems: 1}))
    }

    private async listFileSystems(): Promise<FileSystemDescription[]> {
        const fileSystems: FileSystemDescription[] = []
        let marker: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.efs.send(new DescribeFileSystemsCommand({Marker: marker}))
            fileSystems.push(...(response.FileSystems ?? []))
            marker = response.NextMarker
            if (!marker) return fileSystems
        }
        throw new RuntimeError(`EFS kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async loadFileSystem(id: string): Promise<FileSystemDescription | null> {
        try {
            const response = await this.efs.send(new DescribeFileSystemsCommand({FileSystemId: id}))
            return response.FileSystems?.[0] ?? null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }

    private async listMountTargets(fileSystemId: string): Promise<MountTargetDescription[]> {
        const targets: MountTargetDescription[] = []
        let marker: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.efs.send(new DescribeMountTargetsCommand({FileSystemId: fileSystemId, Marker: marker}))
            targets.push(...(response.MountTargets ?? []))
            marker = response.NextMarker
            if (!marker) return targets
        }
        throw new RuntimeError(`EFS kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listAccessPoints(fileSystemId: string): Promise<AccessPointDescription[]> {
        const accessPoints: AccessPointDescription[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.efs.send(new DescribeAccessPointsCommand({FileSystemId: fileSystemId, NextToken: nextToken}))
            accessPoints.push(...(response.AccessPoints ?? []))
            nextToken = response.NextToken
            if (!nextToken) return accessPoints
        }
        throw new RuntimeError(`EFS kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }
}

function fileSystemResource(fileSystem: FileSystemDescription): CloudResource {
    const id = fileSystem.FileSystemId ?? ''
    const tags = (fileSystem.Tags ?? []).map((tag) => ({key: tag.Key ?? '', value: tag.Value ?? ''}))
    return {
        id,
        name: fileSystem.Name || tags.find((tag) => tag.key === 'Name')?.value || id,
        cloud: 'aws',
        service: 'filestorage',
        type: 'efs-file-system',
        region: null,
        createdAt: fileSystem.CreationTime?.toISOString() ?? null,
        status: fileSystem.LifeCycleState ?? null,
        metadata: {
            provider: 'aws',
            arn: fileSystem.FileSystemArn,
            sizeBytes: fileSystem.SizeInBytes?.Value ?? null,
            performanceMode: fileSystem.PerformanceMode,
            throughputMode: fileSystem.ThroughputMode,
            encrypted: fileSystem.Encrypted,
            mountTargetCount: fileSystem.NumberOfMountTargets ?? 0,
            tags,
        },
    }
}

function mountTargetView(target: MountTargetDescription) {
    return {
        id: target.MountTargetId ?? '',
        state: target.LifeCycleState ?? null,
        subnetId: target.SubnetId ?? null,
        ipAddress: target.IpAddress ?? null,
        ipv6Address: target.Ipv6Address ?? null,
        availabilityZone: target.AvailabilityZoneName ?? null,
    }
}

function accessPointView(accessPoint: AccessPointDescription) {
    return {
        id: accessPoint.AccessPointId ?? '',
        name: accessPoint.Name ?? null,
        state: accessPoint.LifeCycleState ?? null,
        rootDirectory: accessPoint.RootDirectory?.Path ?? null,
        posixUser: accessPoint.PosixUser ? {uid: accessPoint.PosixUser.Uid, gid: accessPoint.PosixUser.Gid} : null,
    }
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.status]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

function optionalOneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined {
    if (value === undefined || value === '') return undefined
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    throw new ValidationError(`${field} must be one of ${allowed.join(', ')}`)
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'FileSystemNotFound' || value.$metadata?.httpStatusCode === 404
}

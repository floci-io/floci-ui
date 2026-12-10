import {describe, expect, test} from 'bun:test'
import {
    CreateFileSystemCommand,
    DeleteFileSystemCommand,
    DescribeAccessPointsCommand,
    DescribeFileSystemsCommand,
    DescribeMountTargetsCommand,
    type EFSClient,
    type FileSystemDescription,
} from '@aws-sdk/client-efs'
import {AwsEfsAdapter} from './AwsEfsAdapter'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsEfsAdapter({send} as unknown as EFSClient)
}

const SHARED: FileSystemDescription = {
    FileSystemId: 'fs-111',
    FileSystemArn: 'arn:aws:elasticfilesystem:us-east-1:000000000000:file-system/fs-111',
    CreationTime: new Date('2026-12-01T00:00:00Z'),
    LifeCycleState: 'available',
    NumberOfMountTargets: 1,
    SizeInBytes: {Value: 6144},
    PerformanceMode: 'generalPurpose',
    ThroughputMode: 'bursting',
    Encrypted: false,
    CreationToken: 't1',
    OwnerId: '000000000000',
    Tags: [{Key: 'Name', Value: 'shared'}],
}

describe('AwsEfsAdapter list', () => {
    test('is empty when there are no file systems', async () => {
        expect(await createAdapter(async () => ({FileSystems: []})).list()).toEqual([])
    })

    test('shows state, size and performance mode, naming a file system by its Name tag', async () => {
        const [resource] = await createAdapter(async () => ({FileSystems: [SHARED]})).list()

        expect(resource).toMatchObject({id: 'fs-111', name: 'shared', status: 'available', type: 'efs-file-system'})
        expect(resource.metadata).toMatchObject({sizeBytes: 6144, performanceMode: 'generalPurpose', mountTargetCount: 1})
        // The inspector reads tags as key and value pairs.
        expect(resource.metadata.tags).toEqual([{key: 'Name', value: 'shared'}])
    })

    test('follows the marker across pages and searches name, id and state', async () => {
        const adapter = createAdapter(async (command) => {
            const marker = (command as DescribeFileSystemsCommand).input.Marker
            return marker ? {FileSystems: [{FileSystemId: 'fs-222', LifeCycleState: 'creating'}]} : {FileSystems: [SHARED], NextMarker: 'next'}
        })

        expect((await adapter.list()).map((resource) => resource.id)).toEqual(['fs-111', 'fs-222'])
        expect((await adapter.list({search: 'SHARED'})).map((resource) => resource.id)).toEqual(['fs-111'])
        expect((await adapter.list({search: 'creating'})).map((resource) => resource.id)).toEqual(['fs-222'])
    })

    test('refuses a runtime that never stops paging', async () => {
        const adapter = createAdapter(async () => ({FileSystems: [], NextMarker: 'again'}))

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsEfsAdapter get', () => {
    test('adds the mount targets and access points of the file system', async () => {
        const asked: unknown[] = []
        const adapter = createAdapter(async (command) => {
            asked.push((command as {input: unknown}).input)
            if (command instanceof DescribeFileSystemsCommand) return {FileSystems: [SHARED]}
            if (command instanceof DescribeMountTargetsCommand) {
                return {MountTargets: [{MountTargetId: 'fsmt-1', LifeCycleState: 'available', SubnetId: 'subnet-1', IpAddress: '10.0.0.10'}]}
            }
            if (command instanceof DescribeAccessPointsCommand) {
                return {AccessPoints: [{AccessPointId: 'fsap-1', LifeCycleState: 'available', RootDirectory: {Path: '/data'}, PosixUser: {Uid: 1000, Gid: 1000}}]}
            }
            return {}
        })

        const resource = await adapter.get('fs-111')

        expect(resource?.metadata.mountTargets).toEqual([
            {id: 'fsmt-1', state: 'available', subnetId: 'subnet-1', ipAddress: '10.0.0.10', ipv6Address: null, availabilityZone: null},
        ])
        expect(resource?.metadata.accessPoints).toEqual([
            {id: 'fsap-1', name: null, state: 'available', rootDirectory: '/data', posixUser: {uid: 1000, gid: 1000}},
        ])
        expect(asked).toContainEqual({FileSystemId: 'fs-111', Marker: undefined})
        expect(asked).toContainEqual({FileSystemId: 'fs-111', NextToken: undefined})
    })

    test('is null for a missing file system and does not hide other failures', async () => {
        const missing = createAdapter(async () => {
            throw Object.assign(new Error('gone'), {name: 'FileSystemNotFound'})
        })
        const denied = createAdapter(async () => {
            throw Object.assign(new Error('denied'), {name: 'AccessDeniedException'})
        })

        expect(await missing.get('fs-000')).toBeNull()
        await expect(denied.get('fs-000')).rejects.toThrow('denied')
    })
})

describe('AwsEfsAdapter create', () => {
    test('sends a creation token, the chosen modes and the name as a tag', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return SHARED
        })

        await adapter.create({values: {name: ' shared ', performanceMode: 'maxIO', throughputMode: 'bursting', encrypted: 'true'}})

        const {input} = sent[0] as CreateFileSystemCommand
        expect(input).toMatchObject({
            PerformanceMode: 'maxIO',
            ThroughputMode: 'bursting',
            Encrypted: true,
            Tags: [{Key: 'Name', Value: 'shared'}],
        })
        expect(input.CreationToken).toMatch(/^[0-9a-f-]{36}$/)
    })

    test('leaves the modes to the runtime and sends no tag when nothing is chosen', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {FileSystemId: 'fs-333'}
        }).create({values: {}})

        const {input} = sent[0] as CreateFileSystemCommand
        expect(input.PerformanceMode).toBeUndefined()
        expect(input.ThroughputMode).toBeUndefined()
        expect(input.Encrypted).toBe(false)
        expect(input.Tags).toBeUndefined()
    })

    test('rejects values the form does not offer', async () => {
        const adapter = createAdapter()

        for (const values of [{performanceMode: 'fast'}, {throughputMode: 'provisioned'}, {encrypted: 'maybe'}, {name: 'x'.repeat(257)}]) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
    })
})

describe('AwsEfsAdapter delete', () => {
    test('deletes by id and lets the in-use error through for the shared mapper', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            throw Object.assign(new Error('in use'), {name: 'FileSystemInUse'})
        })

        await expect(adapter.delete('fs-111')).rejects.toMatchObject({name: 'FileSystemInUse'})
        expect((sent[0] as DeleteFileSystemCommand).input).toEqual({FileSystemId: 'fs-111'})
    })
})

test('keeps IPv6-only and dual-stack mount addresses in inspection', async () => {
    const adapter = createAdapter(async command => {
        if (command instanceof DescribeFileSystemsCommand) return {FileSystems: [SHARED]}
        if (command instanceof DescribeMountTargetsCommand) return {MountTargets: [{MountTargetId: 'v6', Ipv6Address: 'fd00::25'}, {MountTargetId: 'dual', IpAddress: '10.0.0.25', Ipv6Address: 'fd00::26'}]}
        return {}
    })
    expect((await adapter.get('fs-111'))?.metadata.mountTargets).toMatchObject([{id: 'v6', ipAddress: null, ipv6Address: 'fd00::25'}, {id: 'dual', ipAddress: '10.0.0.25', ipv6Address: 'fd00::26'}])
})


test('rejects Max I/O with Elastic before sending a provider request', async () => {
    const sent: unknown[] = []
    const adapter = createAdapter(async command => { sent.push(command); return SHARED })
    await expect(adapter.create({values: {performanceMode: 'maxIO', throughputMode: 'elastic'}})).rejects.toBeInstanceOf(ValidationError)
    expect(sent).toHaveLength(0)
    await adapter.create({values: {performanceMode: 'generalPurpose', throughputMode: 'elastic'}})
    expect(sent).toHaveLength(1)
})

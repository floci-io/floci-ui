import {describe, expect, test} from 'vitest'
import {cloudQueryKeys, cloudQueryScope, isExplorerListKey} from './cloudQueries'
import {storageObjectsKey} from '@/lib/storageQueryKeys'

const ACCOUNT = '111111111111'

describe('explorer query keys', () => {
    test('an AWS list is cached per account and region', () => {
        expect(cloudQueryKeys.explorer('aws', 'storage', ACCOUNT, 'us-east-2'))
            .toEqual(['cloud-resources', ACCOUNT, 'us-east-2', 'aws', 'storage'])
        expect(cloudQueryKeys.explorerResource('aws', 'storage', ACCOUNT, null, 'logs'))
            .toEqual(['cloud-resource', ACCOUNT, null, 'aws', 'storage', 'logs'])
    })

    test('another cloud\'s list is cached once, whatever AWS account is selected', () => {
        expect(cloudQueryKeys.explorer('azure', 'storage', ACCOUNT, 'us-east-2')).toEqual(['cloud-resources', 'azure', 'storage'])
        expect(cloudQueryKeys.explorerResource('gcp', 'k8s', ACCOUNT, null)).toEqual(['cloud-resource', 'gcp', 'k8s'])
        expect(cloudQueryScope('oci', ACCOUNT, null)).toEqual([])
        expect(storageObjectsKey({accountId: ACCOUNT, region: 'us-east-2', cloud: 'gcp', bucketId: 'b'}))
            .toEqual(['storage-objects', 'gcp', 'b'])
    })

    test('recognises a list of the service in any account, with its search and filters', () => {
        expect(isExplorerListKey([...cloudQueryKeys.explorer('aws', 'k8s', ACCOUNT, null), 'search', {}], 'aws', 'k8s')).toBe(true)
        expect(isExplorerListKey(cloudQueryKeys.explorer('aws', 'k8s', '222222222222', 'eu-west-1'), 'aws', 'k8s')).toBe(true)
        expect(isExplorerListKey([...cloudQueryKeys.explorer('azure', 'k8s', ACCOUNT, null), '', {}], 'azure', 'k8s')).toBe(true)
        expect(isExplorerListKey(cloudQueryKeys.explorer('azure', 'storage', ACCOUNT, null), 'azure', 'k8s')).toBe(false)
        expect(isExplorerListKey(cloudQueryKeys.explorerResource('aws', 'k8s', ACCOUNT, null), 'aws', 'k8s')).toBe(false)
    })
})

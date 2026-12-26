import {describe, expect, it} from 'vitest'
import type {CloudStatus} from '@/types/cloud'
import {resourceDetailFor, runtimeDetailFor, serviceMetaLabel} from './cloudConsoleHome.utils'

const status = (runtime: CloudStatus['runtime']) => ({runtime}) as CloudStatus

describe('Console Home status copy', () => {
    it('describes a reachable runtime without naming console internals', () => {
        expect(runtimeDetailFor('aws', status('reachable'))).toBe('Connected to the local emulator')
    })

    it.each([
        [status('coming_soon'), false, false, 0, 'Not available in this emulator yet'],
        [status('reachable'), false, true, 0, 'Loading resources'],
        [status('reachable'), false, false, 0, 'Resources across available services'],
        [status('reachable'), false, false, 2, 'Failed to load 2 services'],
        [status('reachable'), false, true, 1, 'Loading resources; 1 service failed'],
    ] as const)('names resources plainly (%#)', (cloudStatus, statusLoading, resourcesLoading, resourcesErrorCount, expected) => {
        expect(resourceDetailFor(cloudStatus, statusLoading, resourcesLoading, resourcesErrorCount)).toBe(expected)
    })

    it('says when a list is known to be incomplete, after loading and errors', () => {
        expect(resourceDetailFor(status('reachable'), false, false, 0, true)).toBe('Some resources could not be read')
        expect(resourceDetailFor(status('reachable'), false, false, 1, true)).toBe('Failed to load 1 service')
        expect(resourceDetailFor(status('reachable'), false, true, 0, true)).toBe('Loading resources')
        expect(serviceMetaLabel(status('reachable'), false, 'resources', true)).toBe('resources, list incomplete')
        expect(serviceMetaLabel(status('reachable'), false, 'resources')).toBe('resources')
        expect(serviceMetaLabel(status('reachable'), true, 'resources', true)).toBe('loading resources')
    })
})

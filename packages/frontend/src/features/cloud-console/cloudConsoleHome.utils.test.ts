import {describe, expect, it} from 'vitest'
import type {CloudStatus} from '@/types/cloud'
import {resourceDetailFor, runtimeDetailFor, serviceMetaLabel} from './cloudConsoleHome.utils'

const status = (runtime: CloudStatus['runtime']) => ({runtime}) as CloudStatus

describe('Console Home status copy', () => {
    it('describes a reachable runtime without naming console internals', () => {
        expect(runtimeDetailFor('aws', status('reachable'))).toBe('Connected to the local emulator')
    })

    it.each([
        [status('coming_soon'), false, false, false, 'Not available in this emulator yet'],
        [status('reachable'), false, true, false, 'Loading resources'],
        [status('reachable'), false, false, false, 'Resources across available services'],
    ] as const)('names resources plainly (%#)', (cloudStatus, statusLoading, resourcesLoading, resourcesError, expected) => {
        expect(resourceDetailFor(cloudStatus, statusLoading, resourcesLoading, resourcesError)).toBe(expected)
    })

    it('says when a list is known to be incomplete, after loading and errors', () => {
        expect(resourceDetailFor(status('reachable'), false, false, false, true)).toBe('Some resources could not be read')
        expect(resourceDetailFor(status('reachable'), false, false, true, true)).toBe('Resource load failed')
        expect(resourceDetailFor(status('reachable'), false, true, false, true)).toBe('Loading resources')
        expect(serviceMetaLabel(status('reachable'), false, 'resources', true)).toBe('resources, list incomplete')
        expect(serviceMetaLabel(status('reachable'), false, 'resources')).toBe('resources')
        expect(serviceMetaLabel(status('reachable'), true, 'resources', true)).toBe('loading resources')
    })
})

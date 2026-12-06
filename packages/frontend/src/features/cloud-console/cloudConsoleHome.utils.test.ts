import {describe, expect, it} from 'vitest'
import type {CloudStatus} from '@/types/cloud'
import {resourceDetailFor, runtimeDetailFor} from './cloudConsoleHome.utils'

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
})

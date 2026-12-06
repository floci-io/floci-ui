import {describe, expect, test} from 'vitest'
import {explorerServiceOf} from './explorerRoute'

describe('explorerServiceOf', () => {
    test.each([
        ['/cloud-explorer/aws/messaging', 'messaging'],
        ['/cloud-explorer/azure/storage', 'storage'],
        ['/console/aws', undefined],
        ['/settings', undefined],
    ])('reads the service of %s', (pathname, service) => {
        expect(explorerServiceOf(pathname)).toBe(service)
    })
})

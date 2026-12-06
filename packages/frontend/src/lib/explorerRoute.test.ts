import {describe, expect, test} from 'vitest'
import {explorerServiceOf, serviceRouteOf} from './explorerRoute'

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

describe('serviceRouteOf', () => {
    test('opens an explorer route under its cloud', () => {
        expect(serviceRouteOf('azure', {route: 'secrets'})).toBe('/cloud-explorer/azure/secrets')
    })

    test('keeps an absolute route for a page outside Cloud Explorer', () => {
        expect(serviceRouteOf('aws', {route: '/secretsmanager'})).toBe('/secretsmanager')
    })
})

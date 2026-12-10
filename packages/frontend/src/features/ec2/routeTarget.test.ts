import { describe, expect, test } from 'vitest'
import { routeTarget } from './routeTarget'

describe('routeTarget', () => {
  test('shows the transit gateway a route goes to', () => {
    expect(routeTarget({ destinationCidrBlock: '10.99.0.0/16', transitGatewayId: 'tgw-0a1b2c3d' })).toBe('tgw-0a1b2c3d')
  })

  test('shows the local route and the other targets by id', () => {
    expect(routeTarget({ gatewayId: 'local' })).toBe('local')
    expect(routeTarget({ gatewayId: 'igw-0a1b2c3d' })).toBe('igw-0a1b2c3d')
    expect(routeTarget({ natGatewayId: 'nat-0a1b2c3d' })).toBe('nat-0a1b2c3d')
    expect(routeTarget({ vpcPeeringConnectionId: 'pcx-0a1b2c3d' })).toBe('pcx-0a1b2c3d')
  })

  test('shows an instance, a network interface and an egress-only internet gateway', () => {
    expect(routeTarget({ instanceId: 'i-0a1b2c3d', networkInterfaceId: 'eni-0a1b2c3d' })).toBe('i-0a1b2c3d')
    expect(routeTarget({ networkInterfaceId: 'eni-0a1b2c3d' })).toBe('eni-0a1b2c3d')
    expect(routeTarget({ egressOnlyInternetGatewayId: 'eigw-0a1b2c3d' })).toBe('eigw-0a1b2c3d')
  })

  test('shows a dash for a route with no target it knows', () => {
    expect(routeTarget({ destinationCidrBlock: '10.98.0.0/16' })).toBe('\u2014')
  })
})

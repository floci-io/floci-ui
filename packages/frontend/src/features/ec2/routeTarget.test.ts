import { describe, expect, test } from 'vitest'
import { routeDestination, routeTarget } from './routeTarget'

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

  test('shows a carrier gateway, a local gateway and a core network', () => {
    expect(routeTarget({ carrierGatewayId: 'cagw-0a1b2c3d' })).toBe('cagw-0a1b2c3d')
    expect(routeTarget({ localGatewayId: 'lgw-0a1b2c3d' })).toBe('lgw-0a1b2c3d')
    const coreNetwork = 'arn:aws:networkmanager::123456789012:core-network/core-network-0a1b2c3d'
    expect(routeTarget({ coreNetworkArn: coreNetwork })).toBe(coreNetwork)
  })

  test('shows a dash for a route with no target it knows', () => {
    expect(routeTarget({ destinationCidrBlock: '10.98.0.0/16' })).toBe('\u2014')
  })
})

describe('routeDestination', () => {
  test('is the IPv4 destination, or the IPv6 one', () => {
    expect(routeDestination({ destinationCidrBlock: '10.98.0.0/16' })).toBe('10.98.0.0/16')
    expect(routeDestination({ destinationIpv6CidrBlock: '::/0', egressOnlyInternetGatewayId: 'eigw-0a1b2c3d' }))
      .toBe('::/0')
    expect(routeDestination({ gatewayId: 'igw-0a1b2c3d' })).toBeUndefined()
  })
})

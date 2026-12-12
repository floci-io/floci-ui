import {describe, expect, it} from 'vitest'
import {calculateSubnetCidrs, isCidrWithinBlock, isSubnetLayoutWithinBlock, isValidCidr, isValidIpv6Cidr} from './network'
import type {SubnetGroupDef} from './network'

describe('IPv6 CIDR validation', () => {
  it.each([
    '::/0',
    '::1/128',
    '2001:db8::/32',
    '2001:DB8:0:0:0:0:0:1/64',
    'fe80::1:2/10',
    '64:ff9b::192.0.2.1/96',
    '::ffff:10.0.0.1/128',
    ' 2001:db8::/32 ',
  ])('accepts %s', (cidr) => {
    expect(isValidIpv6Cidr(cidr)).toBe(true)
  })

  it.each([
    '',
    '::',
    '::/129',
    '::/',
    '10.0.0.0/16',
    '2001:db8::/32/1',
    '2001:db8::1::/64',
    '2001:db8:0:0:0:0:0:0:1/64',
    '2001:db8:0:0:0:0:0/64',
    '1:2:3:4:5:6:7::8/64',
    '2001:dg8::/32',
    '12345::/16',
    ':1/128',
    '2001:db8:/32',
    '::256.0.0.1/96',
    '::ffff:192.0.2.001/128',
    '::ffff:010.0.0.1/128',
    '64:ff9b::192.0.2.00/96',
    '1.2.3.4::/96',
  ])('rejects %s', (cidr) => {
    expect(isValidIpv6Cidr(cidr)).toBe(false)
  })

  it('is not accepted as an IPv4 CIDR', () => {
    expect(isValidCidr('::/0')).toBe(false)
    expect(isValidCidr('10.0.0.0/16')).toBe(true)
  })

  it('leaves zero-padded octets in a plain IPv4 CIDR as they were', () => {
    expect(isValidCidr('010.0.0.0/16')).toBe(true)
  })
})

describe('subnet layout validation', () => {
  it('rejects the default four subnets in a /28 VPC', () => {
    const groups = [
      {name: 'public', count: 2, isPublic: true},
      {name: 'private', count: 2, isPublic: false},
    ]

    const preview = calculateSubnetCidrs('10.0.0.0/28', groups)

    expect(preview.flatMap((group) => group.cidrs)).toEqual([
      '10.0.0.0/28',
      '10.0.0.16/28',
      '10.0.0.32/28',
      '10.0.0.48/28',
    ])
    expect(isSubnetLayoutWithinBlock('10.0.0.0/28', groups)).toBe(false)
  })

  it('accepts one /28 subnet inside a /28 VPC', () => {
    const groups = [{name: 'public', count: 1, isPublic: true}]

    expect(isSubnetLayoutWithinBlock('10.0.0.0/28', groups)).toBe(true)
    expect(isCidrWithinBlock('10.0.0.0/28', '10.0.0.0/28')).toBe(true)
  })

  it('rejects a mixed-prefix plan whose second subnet is not aligned', () => {
    const groups = [
      {name: 'public', count: 1, isPublic: true, prefix: 28},
      {name: 'private', count: 1, isPublic: false, prefix: 27},
    ]

    expect(isSubnetLayoutWithinBlock('10.0.0.0/24', groups)).toBe(false)
  })

  it('accepts aligned mixed-prefix subnets', () => {
    const groups = [
      {name: 'public', count: 1, isPublic: true, prefix: 27},
      {name: 'private', count: 1, isPublic: false, prefix: 28},
    ]

    expect(isSubnetLayoutWithinBlock('10.0.0.0/24', groups)).toBe(true)
  })

  it.each([
    ['noncanonical VPC', '10.0.0.16/24', [{name: 'public', count: 1, isPublic: true, prefix: 28}]],
    ['invalid octet', '10.256.0.0/24', [{name: 'public', count: 1, isPublic: true}]],
    ['VPC prefix below /16', '10.0.0.0/15', [{name: 'public', count: 1, isPublic: true}]],
    ['VPC prefix above /28', '10.0.0.0/29', [{name: 'public', count: 1, isPublic: true}]],
    ['empty plan', '10.0.0.0/24', []],
    ['zero count', '10.0.0.0/24', [{name: 'public', count: 0, isPublic: true}]],
    ['fractional count', '10.0.0.0/24', [{name: 'public', count: 1.5, isPublic: true}]],
    ['oversized count', '10.0.0.0/24', [{name: 'public', count: Number.MAX_SAFE_INTEGER, isPublic: true}]],
    ['subnet larger than VPC', '10.0.0.0/24', [{name: 'public', count: 1, isPublic: true, prefix: 23}]],
    ['subnet smaller than /28', '10.0.0.0/24', [{name: 'public', count: 1, isPublic: true, prefix: 29}]],
  ] satisfies Array<[string, string, SubnetGroupDef[]]>)('rejects %s', (_, cidr, groups) => {
    expect(isSubnetLayoutWithinBlock(cidr, groups)).toBe(false)
  })
})

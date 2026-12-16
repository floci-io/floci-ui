import type { Ec2Route } from '@/api/aws/ec2.api'

/**
 * The target a route goes to, as the route tables show it: the id of whichever target it names, or a dash. A route
 * to an instance also names the instance's network interface, as AWS reports it, so the instance comes first.
 */
export function routeTarget(r: Ec2Route): string {
  return r.gatewayId ?? r.natGatewayId ?? r.vpcPeeringConnectionId ?? r.transitGatewayId
    ?? r.egressOnlyInternetGatewayId ?? r.instanceId ?? r.networkInterfaceId ?? r.carrierGatewayId
    ?? r.localGatewayId ?? r.coreNetworkArn ?? '\u2014'
}

/** The destination a route matches, IPv4 or IPv6, or undefined for one the route tables don't show (a prefix list). */
export function routeDestination(r: Ec2Route): string | undefined {
  return r.destinationCidrBlock ?? r.destinationIpv6CidrBlock
}

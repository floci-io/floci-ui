import type { Ec2Route } from '@/api/aws/ec2.api'

/**
 * The target a route goes to, as the route tables show it: the id of whichever target it names, or a dash. A route
 * to an instance also names the instance's network interface, as AWS reports it, so the instance comes first.
 */
export function routeTarget(r: Ec2Route): string {
  return r.gatewayId ?? r.natGatewayId ?? r.vpcPeeringConnectionId ?? r.transitGatewayId
    ?? r.egressOnlyInternetGatewayId ?? r.instanceId ?? r.networkInterfaceId ?? '\u2014'
}

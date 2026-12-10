import type { Ec2Route } from '@/api/aws/ec2.api'

/** The target a route goes to, as the route tables show it: the id of whichever target it names, or a dash. */
export function routeTarget(r: Ec2Route): string {
  return r.gatewayId ?? r.natGatewayId ?? r.vpcPeeringConnectionId ?? r.transitGatewayId ?? '\u2014'
}

import {describe, expect, test} from 'bun:test'
import type {EC2Client} from '@aws-sdk/client-ec2'
import {
    AllocateAddressCommand,
    AssociateAddressCommand,
    AssociateRouteTableCommand,
    AuthorizeSecurityGroupEgressCommand,
    AuthorizeSecurityGroupIngressCommand,
    CreateImageCommand,
    CreateInternetGatewayCommand,
    CreateKeyPairCommand,
    CreateNatGatewayCommand,
    CreateRouteCommand,
    CreateRouteTableCommand,
    CreateSecurityGroupCommand,
    CreateSubnetCommand,
    CreateTagsCommand,
    CreateVpcCommand,
    DeleteInternetGatewayCommand,
    DeleteKeyPairCommand,
    DeleteNatGatewayCommand,
    DeleteRouteCommand,
    DeleteRouteTableCommand,
    DeleteSecurityGroupCommand,
    DeleteSubnetCommand,
    DeleteTagsCommand,
    DeleteVpcCommand,
    DeregisterImageCommand,
    DescribeAddressesCommand,
    DescribeAvailabilityZonesCommand,
    DescribeImagesCommand,
    DescribeInstanceTypesCommand,
    DescribeInternetGatewaysCommand,
    DescribeKeyPairsCommand,
    DescribeNatGatewaysCommand,
    DescribeRouteTablesCommand,
    DescribeSecurityGroupsCommand,
    DescribeSubnetsCommand,
    DescribeVpcAttributeCommand,
    DescribeVpcsCommand,
    DetachInternetGatewayCommand,
    DisassociateAddressCommand,
    DisassociateRouteTableCommand,
    GetConsoleOutputCommand,
    RebootInstancesCommand,
    ModifySubnetAttributeCommand,
    ModifyVpcAttributeCommand,
    ReleaseAddressCommand,
    RevokeSecurityGroupEgressCommand,
    RevokeSecurityGroupIngressCommand,
    RunInstancesCommand,
    StartInstancesCommand,
    StopInstancesCommand,
    TerminateInstancesCommand,
} from '@aws-sdk/client-ec2'
import {DescribeLoadBalancersCommand, type ElasticLoadBalancingV2Client} from '@aws-sdk/client-elastic-load-balancing-v2'
import {createEc2Service, isCidrWithinBlock} from './ec2'
import type {SubnetGroup} from './ec2'

function fakeClient(responses: Record<string, unknown> = {}): EC2Client {
    return {
        send: async (cmd: {constructor: {name: string}}) => {
            const name = cmd.constructor.name
            if (name in responses) return responses[name]
            return {}
        },
    } as unknown as EC2Client
}

describe('ec2Service.runInstance', () => {
    test('sends RunInstancesCommand and returns mapped instance', async () => {
        const sentCmds: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sentCmds.push(cmd)
                return {
                    Instances: [{
                        InstanceId: 'i-new123',
                        Tags: [{Key: 'Name', Value: 'my-instance'}],
                        State: {Name: 'pending'},
                    }],
                }
            },
        } as unknown as EC2Client

        const service = createEc2Service(client)
        const result = await service.runInstance({
            name: 'my-instance',
            imageId: 'ami-abc',
            instanceType: 't3.micro',
        })

        expect(sentCmds[0]).toBeInstanceOf(RunInstancesCommand)
        expect(result.instanceId).toBe('i-new123')
        expect(result.name).toBe('my-instance')
        expect(result.state).toBe('pending')
    })
})

describe('ec2Service lifecycle', () => {
    test('startInstance sends StartInstancesCommand with correct id', async () => {
        const sentCmds: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sentCmds.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).startInstance('i-abc')
        expect(sentCmds[0]).toBeInstanceOf(StartInstancesCommand)
    })

    test('stopInstance sends StopInstancesCommand with correct id', async () => {
        const sentCmds: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sentCmds.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).stopInstance('i-abc')
        expect(sentCmds[0]).toBeInstanceOf(StopInstancesCommand)
    })

    test('rebootInstance sends RebootInstancesCommand', async () => {
        const sentCmds: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sentCmds.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).rebootInstance('i-abc')
        expect(sentCmds[0]).toBeInstanceOf(RebootInstancesCommand)
    })

    test('terminateInstance sends TerminateInstancesCommand', async () => {
        const sentCmds: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sentCmds.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).terminateInstance('i-abc')
        expect(sentCmds[0]).toBeInstanceOf(TerminateInstancesCommand)
    })
})

describe('ec2Service.updateInstanceTags', () => {
    test('calls CreateTags for additions and DeleteTags for removals', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        const service = createEc2Service(client)
        await service.updateInstanceTags('i-abc', [{key: 'Env', value: 'prod'}], ['OldKey'])
        expect(sent[0]).toBeInstanceOf(CreateTagsCommand)
        expect(sent[1]).toBeInstanceOf(DeleteTagsCommand)
    })

    test('skips CreateTags when nothing to add', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).updateInstanceTags('i-abc', [], ['OldKey'])
        expect(sent[0]).toBeInstanceOf(DeleteTagsCommand)
        expect(sent).toHaveLength(1)
    })
})

describe('ec2Service.createImage', () => {
    test('sends CreateImageCommand and returns imageId', async () => {
        const client = fakeClient({CreateImageCommand: {ImageId: 'ami-new'}})
        const result = await createEc2Service(client).createImage({instanceId: 'i-abc', name: 'snap-1'})
        expect(result.imageId).toBe('ami-new')
    })
})

describe('ec2Service.deregisterImage', () => {
    test('sends DeregisterImageCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deregisterImage('ami-old')
        expect(sent[0]).toBeInstanceOf(DeregisterImageCommand)
    })
})

describe('ec2Service.listAmis', () => {
    test('requests the complete image catalog and maps launchable AMIs', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                return {
                    Images: [{
                        ImageId: 'ami-amazonlinux2023',
                        Name: 'Amazon Linux 2023',
                    }],
                }
            },
        } as unknown as EC2Client

        const result = await createEc2Service(client).listAmis()

        expect(sent[0]).toBeInstanceOf(DescribeImagesCommand)
        expect((sent[0] as DescribeImagesCommand).input).toEqual({})
        expect(result).toEqual([
            expect.objectContaining({
                imageId: 'ami-amazonlinux2023',
                name: 'Amazon Linux 2023',
            }),
        ])
    })
})

describe('ec2Service.getConsoleOutput', () => {
    test('decodes base64 output', async () => {
        const encoded = Buffer.from('hello console').toString('base64')
        const client = fakeClient({GetConsoleOutputCommand: {Output: encoded}})
        const result = await createEc2Service(client).getConsoleOutput('i-abc')
        expect(result.output).toBe('hello console')
    })

    test('returns empty output when operation is unsupported', async () => {
        const client: EC2Client = {
            send: async () => { throw new Error('GetConsoleOutput is not supported') },
        } as unknown as EC2Client
        const result = await createEc2Service(client).getConsoleOutput('i-abc')
        expect(result.output).toBe('')
    })
})

describe('ec2Service key pairs', () => {
    test('listKeyPairs returns empty array when unsupported', async () => {
        const client: EC2Client = {
            send: async () => { throw new Error('DescribeKeyPairs is not supported') },
        } as unknown as EC2Client
        const result = await createEc2Service(client).listKeyPairs()
        expect(result).toEqual([])
    })

    test('createKeyPair sends CreateKeyPairCommand and returns material', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                return {KeyPairId: 'kp-1', KeyName: 'my-key', KeyMaterial: '-----BEGIN RSA-----'}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createKeyPair('my-key')
        expect(sent[0]).toBeInstanceOf(CreateKeyPairCommand)
        expect(result.keyName).toBe('my-key')
        expect(result.keyMaterial).toBe('-----BEGIN RSA-----')
    })

    test('deleteKeyPair sends DeleteKeyPairCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deleteKeyPair('my-key')
        expect(sent[0]).toBeInstanceOf(DeleteKeyPairCommand)
    })
})

describe('ec2Service security groups', () => {
    test('listSecurityGroups returns empty array when unsupported', async () => {
        const client: EC2Client = {
            send: async () => { throw new Error('DescribeSecurityGroups is not supported') },
        } as unknown as EC2Client
        expect(await createEc2Service(client).listSecurityGroups()).toEqual([])
    })

    test('createSecurityGroup sends CreateSecurityGroupCommand and returns groupId', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => { sent.push(cmd); return {GroupId: 'sg-new'} },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createSecurityGroup('web', 'Web SG', 'vpc-1')
        expect(sent[0]).toBeInstanceOf(CreateSecurityGroupCommand)
        expect(result.groupId).toBe('sg-new')
    })

    test('deleteSecurityGroup sends DeleteSecurityGroupCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deleteSecurityGroup('sg-1')
        expect(sent[0]).toBeInstanceOf(DeleteSecurityGroupCommand)
    })

    test('authorizeSecurityGroupIngress sends correct command', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).authorizeSecurityGroupIngress('sg-1', {protocol: 'tcp', fromPort: 80, toPort: 80, cidr: '0.0.0.0/0'})
        expect(sent[0]).toBeInstanceOf(AuthorizeSecurityGroupIngressCommand)
    })

    test('revokeSecurityGroupIngress sends correct command', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).revokeSecurityGroupIngress('sg-1', {protocol: 'tcp', fromPort: 80, toPort: 80, cidr: '0.0.0.0/0'})
        expect(sent[0]).toBeInstanceOf(RevokeSecurityGroupIngressCommand)
    })

    test('authorizeSecurityGroupEgress sends correct command', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).authorizeSecurityGroupEgress('sg-1', {protocol: 'tcp', fromPort: 443, toPort: 443, cidr: '0.0.0.0/0'})
        expect(sent[0]).toBeInstanceOf(AuthorizeSecurityGroupEgressCommand)
    })

    test('revokeSecurityGroupEgress sends correct command', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).revokeSecurityGroupEgress('sg-1', {protocol: 'tcp', fromPort: 443, toPort: 443, cidr: '0.0.0.0/0'})
        expect(sent[0]).toBeInstanceOf(RevokeSecurityGroupEgressCommand)
    })
})

describe('ec2Service VPCs and subnets', () => {
    test('listVpcs returns empty array when unsupported', async () => {
        const client: EC2Client = {
            send: async () => { throw new Error('DescribeVpcs is not supported') },
        } as unknown as EC2Client
        expect(await createEc2Service(client).listVpcs()).toEqual([])
    })

    test('createVpc sends CreateVpcCommand and returns mapped vpc', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => { sent.push(cmd); return {Vpc: {VpcId: 'vpc-new', CidrBlock: '10.0.0.0/16', IsDefault: false}} },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createVpc('10.0.0.0/16')
        expect(sent[0]).toBeInstanceOf(CreateVpcCommand)
        expect(result.vpcId).toBe('vpc-new')
        expect(result.cidrBlock).toBe('10.0.0.0/16')
    })

    test('deleteVpc sends DeleteVpcCommand as final command', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        const elb = {send: async () => ({LoadBalancers: []})} as unknown as ElasticLoadBalancingV2Client
        await createEc2Service(client, elb).deleteVpc('vpc-1')
        // deleteVpc first cleans up SGs, subnets, IGWs, RTBs then sends DeleteVpcCommand last
        expect(sent[sent.length - 1]).toBeInstanceOf(DeleteVpcCommand)
    })

    test('deleteVpc leaves resources untouched when a load balancer uses the VPC', async () => {
        const ec2Commands: unknown[] = []
        const client: EC2Client = {
            send: async (command: unknown) => { ec2Commands.push(command); return {} },
        } as unknown as EC2Client
        const elb: ElasticLoadBalancingV2Client = {
            send: async (command: unknown) => {
                expect(command).toBeInstanceOf(DescribeLoadBalancersCommand)
                return {LoadBalancers: [{LoadBalancerName: 'web', VpcId: 'vpc-1'}]}
            },
        } as unknown as ElasticLoadBalancingV2Client

        await expect(createEc2Service(client, elb).deleteVpc('vpc-1'))
            .rejects.toThrow('Delete load balancer web before deleting VPC vpc-1')
        expect(ec2Commands).toHaveLength(0)
    })

    test('deleteVpc checks later load balancer pages before cleanup', async () => {
        const ec2Commands: unknown[] = []
        const client = {send: async (command: unknown) => { ec2Commands.push(command); return {} }} as unknown as EC2Client
        const markers: (string | undefined)[] = []
        const elb = {
            send: async (command: DescribeLoadBalancersCommand) => {
                markers.push(command.input.Marker)
                return command.input.Marker
                    ? {LoadBalancers: [{LoadBalancerName: 'nlb', VpcId: 'vpc-1'}]}
                    : {LoadBalancers: [{LoadBalancerName: 'other', VpcId: 'vpc-2'}], NextMarker: 'second'}
            },
        } as unknown as ElasticLoadBalancingV2Client

        await expect(createEc2Service(client, elb).deleteVpc('vpc-1'))
            .rejects.toThrow('Delete load balancer nlb before deleting VPC vpc-1')
        expect(markers).toEqual([undefined, 'second'])
        expect(ec2Commands).toHaveLength(0)
    })

    test('listSubnets returns empty array when unsupported', async () => {
        const client: EC2Client = {
            send: async () => { throw new Error('DescribeSubnets is not supported') },
        } as unknown as EC2Client
        expect(await createEc2Service(client).listSubnets()).toEqual([])
    })

    test('createSubnet sends CreateSubnetCommand and returns mapped subnet', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                return {Subnet: {SubnetId: 'subnet-new', VpcId: 'vpc-1', CidrBlock: '10.0.1.0/24', AvailabilityZone: 'us-east-1a'}}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createSubnet('vpc-1', '10.0.1.0/24', 'us-east-1a')
        expect(sent[0]).toBeInstanceOf(CreateSubnetCommand)
        expect(result.subnetId).toBe('subnet-new')
        expect(result.availabilityZone).toBe('us-east-1a')
    })

    test('deleteSubnet sends DeleteSubnetCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deleteSubnet('subnet-1')
        expect(sent[0]).toBeInstanceOf(DeleteSubnetCommand)
    })

    test('modifySubnetMapPublicIp sends ModifySubnetAttributeCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).modifySubnetMapPublicIp('subnet-1', true)
        expect(sent[0]).toBeInstanceOf(ModifySubnetAttributeCommand)
    })

    test('getVpcAttributes returns dns settings from two parallel describe calls', async () => {
        const client = fakeClient({
            DescribeVpcAttributeCommand: {AttributeValue: {Value: true}},
        })
        const result = await createEc2Service(client).getVpcAttributes('vpc-1')
        expect(result).toHaveProperty('enableDnsHostnames')
        expect(result).toHaveProperty('enableDnsSupport')
    })

    test('modifyVpcAttribute sends ModifyVpcAttributeCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).modifyVpcAttribute('vpc-1', 'enableDnsHostnames', true)
        expect(sent[0]).toBeInstanceOf(ModifyVpcAttributeCommand)
    })
})

describe('ec2Service Internet Gateways', () => {
    test('listInternetGateways returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeInternetGateways is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listInternetGateways()).toEqual([])
    })

    test('createInternetGateway sends CreateInternetGatewayCommand and returns mapped igw', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-0a1b2c3d', Attachments: [], Tags: []}}
                return {}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createInternetGateway()
        expect(sent[0]).toBeInstanceOf(CreateInternetGatewayCommand)
        expect(result.internetGatewayId).toBe('igw-0a1b2c3d')
    })

    test('deleteInternetGateway detaches all VPCs then deletes', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof DescribeInternetGatewaysCommand) {
                    return {InternetGateways: [{InternetGatewayId: 'igw-0a1b2c3d', Attachments: [{VpcId: 'vpc-0a1b2c3d', State: 'available'}]}]}
                }
                return {}
            },
        } as unknown as EC2Client
        await createEc2Service(client).deleteInternetGateway('igw-0a1b2c3d')
        expect(sent[0]).toBeInstanceOf(DescribeInternetGatewaysCommand)
        expect(sent[1]).toBeInstanceOf(DetachInternetGatewayCommand)
        expect(sent[2]).toBeInstanceOf(DeleteInternetGatewayCommand)
    })
})

describe('ec2Service NAT Gateways', () => {
    test('listNatGateways returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeNatGateways is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listNatGateways()).toEqual([])
    })

    test('createNatGateway auto-allocates EIP when allocationId is absent', async () => {
        const sent: unknown[] = []
        let attempt = 0
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-0a1b2c3d', PublicIp: '1.2.3.4'}
                if (cmd instanceof CreateNatGatewayCommand) return {NatGateway: {NatGatewayId: 'nat-0a1b2c3d', SubnetId: 'subnet-1', VpcId: 'vpc-1'}}
                if (cmd instanceof DescribeNatGatewaysCommand) {
                    attempt++
                    return {NatGateways: [{NatGatewayId: 'nat-0a1b2c3d', SubnetId: 'subnet-1', VpcId: 'vpc-1', State: attempt >= 1 ? 'available' : 'pending'}]}
                }
                return {}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).createNatGateway({subnetId: 'subnet-1'})
        expect(sent[0]).toBeInstanceOf(AllocateAddressCommand)
        expect(sent[1]).toBeInstanceOf(CreateNatGatewayCommand)
        expect(result.natGatewayId).toBe('nat-0a1b2c3d')
    })

    test('deleteNatGateway sends DeleteNatGatewayCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof DescribeNatGatewaysCommand) return {NatGateways: [{NatGatewayId: 'nat-0a1b2c3d', State: 'deleted'}]}
                return {}
            },
        } as unknown as EC2Client
        await createEc2Service(client).deleteNatGateway('nat-0a1b2c3d')
        expect(sent[0]).toBeInstanceOf(DeleteNatGatewayCommand)
    })
})

describe('ec2Service Route Tables', () => {
    test('listRouteTables returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeRouteTables is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listRouteTables()).toEqual([])
    })

    test('listRouteTables reports routes to a transit gateway and to an instance', async () => {
        const client: EC2Client = {
            send: async () => ({RouteTables: [{RouteTableId: 'rtb-0a1b2c3d', VpcId: 'vpc-0a1b2c3d', Routes: [
                {DestinationCidrBlock: '10.99.0.0/16', TransitGatewayId: 'tgw-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
                {DestinationCidrBlock: '10.97.0.0/16', InstanceId: 'i-0a1b2c3d', NetworkInterfaceId: 'eni-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
            ]}]}),
        } as unknown as EC2Client
        const [table] = await createEc2Service(client).listRouteTables()
        expect(table.routes).toEqual([{
            destinationCidrBlock: '10.99.0.0/16', gatewayId: undefined, natGatewayId: undefined,
            vpcPeeringConnectionId: undefined, transitGatewayId: 'tgw-0a1b2c3d', egressOnlyInternetGatewayId: undefined,
            instanceId: undefined, networkInterfaceId: undefined, state: 'active', origin: 'CreateRoute',
        }, {
            destinationCidrBlock: '10.97.0.0/16', gatewayId: undefined, natGatewayId: undefined,
            vpcPeeringConnectionId: undefined, transitGatewayId: undefined, egressOnlyInternetGatewayId: undefined,
            instanceId: 'i-0a1b2c3d', networkInterfaceId: 'eni-0a1b2c3d', state: 'active', origin: 'CreateRoute',
        }])
    })

    test('listRouteTables reports an IPv6 destination and the carrier, local and core network targets', async () => {
        const client: EC2Client = {
            send: async () => ({RouteTables: [{RouteTableId: 'rtb-0a1b2c3d', VpcId: 'vpc-0a1b2c3d', Routes: [
                {DestinationIpv6CidrBlock: '::/0', EgressOnlyInternetGatewayId: 'eigw-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
                {DestinationCidrBlock: '10.96.0.0/16', CarrierGatewayId: 'cagw-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
                {DestinationCidrBlock: '10.95.0.0/16', LocalGatewayId: 'lgw-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
                {DestinationCidrBlock: '10.94.0.0/16', CoreNetworkArn: 'arn:aws:networkmanager::123456789012:core-network/core-network-0a1b2c3d', State: 'active', Origin: 'CreateRoute'},
            ]}]}),
        } as unknown as EC2Client
        const [table] = await createEc2Service(client).listRouteTables()
        expect(table.routes.map((r) => [r.destinationCidrBlock ?? r.destinationIpv6CidrBlock,
            r.egressOnlyInternetGatewayId ?? r.carrierGatewayId ?? r.localGatewayId ?? r.coreNetworkArn])).toEqual([
            ['::/0', 'eigw-0a1b2c3d'],
            ['10.96.0.0/16', 'cagw-0a1b2c3d'],
            ['10.95.0.0/16', 'lgw-0a1b2c3d'],
            ['10.94.0.0/16', 'arn:aws:networkmanager::123456789012:core-network/core-network-0a1b2c3d'],
        ])
        expect(table.routes[0].destinationCidrBlock).toBeUndefined()
    })

    test('createRoute sends CreateRouteCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).createRoute('rtb-0a1b2c3d', {destinationCidrBlock: '0.0.0.0/0', gatewayId: 'igw-0a1b2c3d'})
        expect(sent[0]).toBeInstanceOf(CreateRouteCommand)
        expect((sent[0] as CreateRouteCommand).input).toMatchObject({
            RouteTableId: 'rtb-0a1b2c3d', DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0a1b2c3d',
        })
        expect((sent[0] as CreateRouteCommand).input.DestinationIpv6CidrBlock).toBeUndefined()
    })

    test('createRoute sends an IPv6 destination as DestinationIpv6CidrBlock', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).createRoute('rtb-0a1b2c3d', {destinationIpv6CidrBlock: '::/0', gatewayId: 'igw-0a1b2c3d'})
        expect((sent[0] as CreateRouteCommand).input).toMatchObject({
            RouteTableId: 'rtb-0a1b2c3d', DestinationIpv6CidrBlock: '::/0', GatewayId: 'igw-0a1b2c3d',
        })
        expect((sent[0] as CreateRouteCommand).input.DestinationCidrBlock).toBeUndefined()
    })

    test.each([
        ['neither destination', {gatewayId: 'igw-0a1b2c3d'}],
        ['an empty destination', {destinationCidrBlock: '', gatewayId: 'igw-0a1b2c3d'}],
        ['both destinations', {destinationCidrBlock: '0.0.0.0/0', destinationIpv6CidrBlock: '::/0', gatewayId: 'igw-0a1b2c3d'}],
    ])('createRoute rejects %s without calling EC2', async (_case, input) => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await expect(createEc2Service(client).createRoute('rtb-0a1b2c3d', input)).rejects.toThrow(
            'Exactly one of destinationCidrBlock or destinationIpv6CidrBlock is required',
        )
        expect(sent).toEqual([])
    })

    test('deleteRoute sends DeleteRouteCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deleteRoute('rtb-0a1b2c3d', '0.0.0.0/0')
        expect(sent[0]).toBeInstanceOf(DeleteRouteCommand)
        expect((sent[0] as DeleteRouteCommand).input).toEqual({RouteTableId: 'rtb-0a1b2c3d', DestinationCidrBlock: '0.0.0.0/0'})
    })

    test('deleteRoute addresses an IPv6 destination by DestinationIpv6CidrBlock', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).deleteRoute('rtb-0a1b2c3d', '::/0')
        expect((sent[0] as DeleteRouteCommand).input).toEqual({RouteTableId: 'rtb-0a1b2c3d', DestinationIpv6CidrBlock: '::/0'})
    })

    test('associateRouteTable sends AssociateRouteTableCommand and returns associationId', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => { sent.push(cmd); return {AssociationId: 'rtbassoc-0a1b2c3d'} },
        } as unknown as EC2Client
        const id = await createEc2Service(client).associateRouteTable('rtb-0a1b2c3d', 'subnet-0a1b2c3d')
        expect(sent[0]).toBeInstanceOf(AssociateRouteTableCommand)
        expect(id).toBe('rtbassoc-0a1b2c3d')
    })

    test('disassociateRouteTable sends DisassociateRouteTableCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).disassociateRouteTable('rtbassoc-0a1b2c3d')
        expect(sent[0]).toBeInstanceOf(DisassociateRouteTableCommand)
    })
})

describe('ec2Service Elastic IPs', () => {
    test('listElasticIps returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeAddresses is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listElasticIps()).toEqual([])
    })

    test('allocateElasticIp sends AllocateAddressCommand and returns eip', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-0a1b2c3d', PublicIp: '54.0.0.1', Domain: 'vpc'}
                return {}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).allocateElasticIp()
        expect(sent[0]).toBeInstanceOf(AllocateAddressCommand)
        expect(result.allocationId).toBe('eipalloc-0a1b2c3d')
        expect(result.publicIp).toBe('54.0.0.1')
    })

    test('releaseElasticIp sends ReleaseAddressCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).releaseElasticIp('eipalloc-0a1b2c3d')
        expect(sent[0]).toBeInstanceOf(ReleaseAddressCommand)
    })

    test('associateElasticIp sends AssociateAddressCommand and returns associationId', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (cmd: unknown) => {
                sent.push(cmd)
                if (cmd instanceof AssociateAddressCommand) return {AssociationId: 'eipassoc-test'}
                return {}
            },
        } as unknown as EC2Client
        const result = await createEc2Service(client).associateElasticIp('eipalloc-0a1b2c3d', 'i-test1')
        expect(sent[0]).toBeInstanceOf(AssociateAddressCommand)
        expect(result.associationId).toBe('eipassoc-test')
    })

    test('disassociateElasticIp sends DisassociateAddressCommand', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {send: async (cmd: unknown) => { sent.push(cmd); return {} }} as unknown as EC2Client
        await createEc2Service(client).disassociateElasticIp('eipassoc-test')
        expect(sent[0]).toBeInstanceOf(DisassociateAddressCommand)
    })
})

describe('ec2Service metadata', () => {
    test('listAvailabilityZones returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeAvailabilityZones is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listAvailabilityZones()).toEqual([])
    })

    test('listAvailabilityZones returns mapped zones', async () => {
        const client = fakeClient({
            DescribeAvailabilityZonesCommand: {AvailabilityZones: [{ZoneName: 'us-east-1a', ZoneId: 'use1-az1', State: 'available'}]},
        })
        const result = await createEc2Service(client).listAvailabilityZones()
        expect(result).toHaveLength(1)
        expect(result[0].zoneName).toBe('us-east-1a')
        expect(result[0].zoneId).toBe('use1-az1')
    })

    test('listInstanceTypes returns empty array when unsupported', async () => {
        const client: EC2Client = {send: async () => { throw new Error('DescribeInstanceTypes is not supported') }} as unknown as EC2Client
        expect(await createEc2Service(client).listInstanceTypes()).toEqual([])
    })

    test('listInstanceTypes returns mapped types', async () => {
        const client = fakeClient({
            DescribeInstanceTypesCommand: {InstanceTypes: [{InstanceType: 't3.micro', VCpuInfo: {DefaultVCpus: 2}, MemoryInfo: {SizeInMiB: 1024}}]},
        })
        const result = await createEc2Service(client).listInstanceTypes()
        expect(result).toHaveLength(1)
        expect(result[0].instanceType).toBe('t3.micro')
        expect(result[0].vcpu).toBe(2)
        expect(result[0].memoryMiB).toBe(1024)
    })
})

describe('ec2Service VPC wizard subnet boundaries', () => {
    test('recognizes CIDRs that fit wholly inside the VPC', () => {
        expect(isCidrWithinBlock('10.0.0.0/28', '10.0.0.0/28')).toBe(true)
        expect(isCidrWithinBlock('10.0.0.16/28', '10.0.0.0/28')).toBe(false)
    })

    test('rejects an overflowing subnet plan before creating any resource', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                return {}
            },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'small-vpc',
            cidrBlock: '10.0.0.0/28',
            subnetGroups: [
                {name: 'public', count: 2, isPublic: true},
                {name: 'private', count: 2, isPublic: false},
            ],
            natGateway: false,
        })).rejects.toThrow('does not fit within VPC CIDR')
        expect(sent).toHaveLength(0)
    })

    test.each([
        ['noncanonical VPC', '10.0.0.16/24', [{name: 'public', count: 1, isPublic: true, prefix: 28}]],
        ['invalid octet', '10.256.0.0/24', [{name: 'public', count: 1, isPublic: true}]],
        ['invalid VPC prefix', '10.0.0.0/29', [{name: 'public', count: 1, isPublic: true}]],
        ['empty plan', '10.0.0.0/24', []],
        ['fractional count', '10.0.0.0/24', [{name: 'public', count: 1.5, isPublic: true}]],
        ['oversized count', '10.0.0.0/24', [{name: 'public', count: Number.MAX_SAFE_INTEGER, isPublic: true}]],
        ['subnet larger than VPC', '10.0.0.0/24', [{name: 'public', count: 1, isPublic: true, prefix: 23}]],
        ['unaligned mixed-prefix plan', '10.0.0.0/24', [
            {name: 'public', count: 1, isPublic: true, prefix: 28},
            {name: 'private', count: 1, isPublic: false, prefix: 27},
        ]],
    ] satisfies Array<[string, string, SubnetGroup[]]>)('rejects %s without AWS calls', async (_, cidrBlock, subnetGroups) => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (command: unknown) => { sent.push(command); return {} },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'invalid-plan', cidrBlock, subnetGroups, natGateway: false,
        })).rejects.toThrow()
        expect(sent).toHaveLength(0)
    })

    test('creates a valid single /28 subnet with its public route', async () => {
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-small'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-small'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: 'subnet-small'}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: 'rtb-small'}}
                return {}
            },
        } as unknown as EC2Client

        const result = await createEc2Service(client).createVpcWizard({
            name: 'small-vpc', cidrBlock: '10.0.0.0/28',
            subnetGroups: [{name: 'public', count: 1, isPublic: true}],
            natGateway: false,
        })

        expect(result.vpcId).toBe('vpc-small')
        expect(result.publicSubnetIds).toEqual(['subnet-small'])
        expect(result.privateSubnetIds).toEqual([])
        const subnets = sent.filter((command): command is CreateSubnetCommand => command instanceof CreateSubnetCommand)
        expect(subnets).toHaveLength(1)
        expect(subnets[0].input).toMatchObject({VpcId: 'vpc-small', CidrBlock: '10.0.0.0/28'})
        const route = sent.find((command) => command instanceof CreateRouteCommand) as CreateRouteCommand
        expect(route.input).toMatchObject({RouteTableId: 'rtb-small', DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-small'})
    })
})

describe('ec2Service VPC wizard rollback', () => {
    test('removes resources created before a later subnet fails', async () => {
        const sent: unknown[] = []
        const failure = new Error('InvalidSubnet.Range')
        let subnetCount = 0
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) {
                    if (++subnetCount === 2) throw failure
                    return {Subnet: {SubnetId: 'subnet-1'}}
                }
                return {}
            },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'partial-vpc', cidrBlock: '10.0.0.0/24',
            subnetGroups: [{name: 'public', count: 2, isPublic: true, prefix: 28}],
            natGateway: false,
        })).rejects.toBe(failure)

        expect(sent.slice(-4).map((command) => command?.constructor.name)).toEqual([
            'DeleteSubnetCommand', 'DetachInternetGatewayCommand',
            'DeleteInternetGatewayCommand', 'DeleteVpcCommand',
        ])
        expect((sent.at(-4) as DeleteSubnetCommand).input).toEqual({SubnetId: 'subnet-1'})
        expect((sent.at(-1) as DeleteVpcCommand).input).toEqual({VpcId: 'vpc-1'})
    })

    test('disassociates the route table before removing subnets after a later failure', async () => {
        const sent: unknown[] = []
        const failure = new Error('address allocation failed')
        let subnetCount = 0
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: `subnet-${++subnetCount}`}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: 'rtb-1'}}
                if (command instanceof AssociateRouteTableCommand) return {AssociationId: 'rtbassoc-1'}
                if (command instanceof AllocateAddressCommand) throw failure
                return {}
            },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'partial-vpc', cidrBlock: '10.0.0.0/24',
            subnetGroups: [
                {name: 'public', count: 1, isPublic: true, prefix: 28},
                {name: 'private', count: 1, isPublic: false, prefix: 28},
            ],
            natGateway: true,
        })).rejects.toBe(failure)

        expect(sent.slice(-7).map((command) => command?.constructor.name)).toEqual([
            'DisassociateRouteTableCommand', 'DeleteRouteTableCommand',
            'DeleteSubnetCommand', 'DeleteSubnetCommand',
            'DetachInternetGatewayCommand', 'DeleteInternetGatewayCommand', 'DeleteVpcCommand',
        ])
        expect((sent.at(-7) as DisassociateRouteTableCommand).input).toEqual({AssociationId: 'rtbassoc-1'})
    })

    test('releases the allocated address when NAT creation is unsupported', async () => {
        const sent: unknown[] = []
        let subnetCount = 0
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: `subnet-${++subnetCount}`}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: 'rtb-1'}}
                if (command instanceof AssociateRouteTableCommand) return {AssociationId: 'rtbassoc-1'}
                if (command instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-1'}
                if (command instanceof CreateNatGatewayCommand) throw new Error('CreateNatGateway is not supported')
                return {}
            },
        } as unknown as EC2Client

        const result = await createEc2Service(client).createVpcWizard({
            name: 'without-nat', cidrBlock: '10.0.0.0/24',
            subnetGroups: [
                {name: 'public', count: 1, isPublic: true, prefix: 28},
                {name: 'private', count: 1, isPublic: false, prefix: 28},
            ],
            natGateway: true,
        })

        expect(result.natGatewayId).toBeUndefined()
        expect(sent.at(-1)).toBeInstanceOf(ReleaseAddressCommand)
        expect((sent.at(-1) as ReleaseAddressCommand).input).toEqual({AllocationId: 'eipalloc-1'})
    })

    test('deletes a created NAT gateway before releasing its address', async () => {
        const sent: unknown[] = []
        const failure = new Error('NAT tagging failed')
        let subnetCount = 0
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: `subnet-${++subnetCount}`}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: 'rtb-1'}}
                if (command instanceof AssociateRouteTableCommand) return {AssociationId: 'rtbassoc-1'}
                if (command instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-1'}
                if (command instanceof CreateNatGatewayCommand) return {NatGateway: {NatGatewayId: 'nat-1'}}
                if (command instanceof CreateTagsCommand && command.input.Resources?.includes('nat-1')) throw failure
                if (command instanceof DescribeNatGatewaysCommand) return {NatGateways: [{State: 'deleted'}]}
                return {}
            },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'partial-nat', cidrBlock: '10.0.0.0/24',
            subnetGroups: [
                {name: 'public', count: 1, isPublic: true, prefix: 28},
                {name: 'private', count: 1, isPublic: false, prefix: 28},
            ],
            natGateway: true,
        })).rejects.toBe(failure)

        const commands = sent.map((command) => command?.constructor.name)
        const deleteNat = commands.indexOf('DeleteNatGatewayCommand')
        const releaseAddress = commands.indexOf('ReleaseAddressCommand')
        const deleteVpc = commands.indexOf('DeleteVpcCommand')
        expect(deleteNat).toBeGreaterThan(-1)
        expect(releaseAddress).toBeGreaterThan(deleteNat)
        expect(deleteVpc).toBeGreaterThan(releaseAddress)
    })

    test('waits for NAT deletion before releasing resources it still uses', async () => {
        const sent: unknown[] = []
        const failure = new Error('NAT tagging failed')
        let subnetCount = 0
        let deletingPolls = 0
        let natDeleted = false
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: `subnet-${++subnetCount}`}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: 'rtb-1'}}
                if (command instanceof AssociateRouteTableCommand) return {AssociationId: 'rtbassoc-1'}
                if (command instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-1'}
                if (command instanceof CreateNatGatewayCommand) return {NatGateway: {NatGatewayId: 'nat-1'}}
                if (command instanceof CreateTagsCommand && command.input.Resources?.includes('nat-1')) throw failure
                if (command instanceof DescribeNatGatewaysCommand) {
                    natDeleted = ++deletingPolls > 16
                    return {NatGateways: [{State: natDeleted ? 'deleted' : 'deleting'}]}
                }
                if ((command instanceof ReleaseAddressCommand || command instanceof DeleteSubnetCommand) && !natDeleted) {
                    throw new Error('DependencyViolation')
                }
                return {}
            },
        } as unknown as EC2Client

        await expect(createEc2Service(client).createVpcWizard({
            name: 'slow-nat', cidrBlock: '10.0.0.0/24',
            subnetGroups: [
                {name: 'public', count: 1, isPublic: true, prefix: 28},
                {name: 'private', count: 1, isPublic: false, prefix: 28},
            ],
            natGateway: true,
        })).rejects.toBe(failure)

        expect(deletingPolls).toBe(17)
        expect(sent.some((command) => command instanceof ReleaseAddressCommand)).toBe(true)
        expect(sent.at(-1)).toBeInstanceOf(DeleteVpcCommand)
    }, 25_000)

    test('omits a private route table rolled back after unsupported route creation', async () => {
        let subnetCount = 0
        let routeTableCount = 0
        let natDeleting = false
        const sent: unknown[] = []
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) return {Subnet: {SubnetId: `subnet-${++subnetCount}`}}
                if (command instanceof CreateRouteTableCommand) return {RouteTable: {RouteTableId: `rtb-${++routeTableCount}`}}
                if (command instanceof AssociateRouteTableCommand) return {AssociationId: 'rtbassoc-1'}
                if (command instanceof AllocateAddressCommand) return {AllocationId: 'eipalloc-1'}
                if (command instanceof CreateNatGatewayCommand) return {NatGateway: {NatGatewayId: 'nat-1'}}
                if (command instanceof DeleteNatGatewayCommand) natDeleting = true
                if (command instanceof DescribeNatGatewaysCommand) {
                    return {NatGateways: [{State: natDeleting ? 'deleted' : 'available'}]}
                }
                if (command instanceof CreateRouteCommand && command.input.NatGatewayId) {
                    throw new Error('CreateRoute is not supported')
                }
                return {}
            },
        } as unknown as EC2Client

        const result = await createEc2Service(client).createVpcWizard({
            name: 'without-private-route', cidrBlock: '10.0.0.0/24',
            subnetGroups: [
                {name: 'public', count: 1, isPublic: true, prefix: 28},
                {name: 'private', count: 1, isPublic: false, prefix: 28},
            ],
            natGateway: true,
        })

        expect(sent.some((command) => command instanceof DeleteRouteTableCommand && command.input.RouteTableId === 'rtb-2')).toBe(true)
        expect(result.privateRouteTableId).toBeUndefined()
        expect(result.natGatewayId).toBeUndefined()
    })

    test('keeps the original failure and continues cleanup if one deletion fails', async () => {
        const sent: unknown[] = []
        const failure = new Error('subnet creation failed')
        let subnetCount = 0
        const client: EC2Client = {
            send: async (command: unknown) => {
                sent.push(command)
                if (command instanceof CreateVpcCommand) return {Vpc: {VpcId: 'vpc-1'}}
                if (command instanceof CreateInternetGatewayCommand) return {InternetGateway: {InternetGatewayId: 'igw-1'}}
                if (command instanceof CreateSubnetCommand) {
                    if (++subnetCount === 2) throw failure
                    return {Subnet: {SubnetId: 'subnet-1'}}
                }
                if (command instanceof DeleteSubnetCommand) throw new Error('deletion failed')
                return {}
            },
        } as unknown as EC2Client
        const warn = console.warn
        const warnings: unknown[][] = []
        console.warn = (...args: unknown[]) => { warnings.push(args) }
        try {
            await expect(createEc2Service(client).createVpcWizard({
                name: 'partial-vpc', cidrBlock: '10.0.0.0/24',
                subnetGroups: [{name: 'public', count: 2, isPublic: true, prefix: 28}],
                natGateway: false,
            })).rejects.toBe(failure)
        } finally {
            console.warn = warn
        }

        expect(warnings).toHaveLength(1)
        expect(sent.at(-1)).toBeInstanceOf(DeleteVpcCommand)
    })
})

// Suppress unused import warnings
void DescribeKeyPairsCommand
void DescribeSecurityGroupsCommand
void DescribeSubnetsCommand
void DescribeVpcAttributeCommand
void DescribeVpcsCommand
void DescribeInternetGatewaysCommand
void DescribeNatGatewaysCommand
void DescribeRouteTablesCommand
void DescribeAddressesCommand
void CreateRouteTableCommand
void ReleaseAddressCommand

import {QueryClient, QueryClientProvider, useQuery} from '@tanstack/react-query'
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {describe, expect, it, vi} from 'vitest'
import {
    createEc2Route, createEc2Vpc, createVpcWizard, deleteEc2Route, deleteEc2Vpc, listEc2InternetGateways, listEc2RouteTables,
    listEc2Vpcs,
} from '@/api/aws/ec2.api'
import {cloudQueryKeys} from '@/api/queries/cloudQueries'
import {DEFAULT_ACCOUNT_ID, getAccountId, setAccountId, useAccountId} from '@/lib/accountStore'
import {useRegion} from '@/lib/regionStore'
import {NetworkingPanel} from './NetworkingPanel'

vi.mock('@/api/aws/ec2.api', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/api/aws/ec2.api')>()
    return {
        ...original,
        createEc2Route: vi.fn(),
        createEc2Vpc: vi.fn(),
        createVpcWizard: vi.fn(),
        deleteEc2Route: vi.fn(),
        deleteEc2Vpc: vi.fn(),
        listEc2SecurityGroups: vi.fn().mockResolvedValue([]),
        listEc2KeyPairs: vi.fn().mockResolvedValue([]),
        listEc2Vpcs: vi.fn().mockResolvedValue([{
            vpcId: 'vpc-1', cidrBlock: '10.0.0.0/16', isDefault: false, tags: [],
        }]),
        listEc2Subnets: vi.fn().mockResolvedValue([]),
        listEc2InternetGateways: vi.fn().mockResolvedValue([]),
        listEc2RouteTables: vi.fn().mockResolvedValue([]),
        listEc2ElasticIps: vi.fn().mockResolvedValue([]),
        listEc2Instances: vi.fn().mockResolvedValue([]),
        getEc2VpcAttributes: vi.fn().mockResolvedValue({enableDnsHostnames: true, enableDnsSupport: true}),
    }
})

describe('NetworkingPanel VPC deletion', () => {
    it('shows the load balancer preflight error after a failed delete', async () => {
        vi.mocked(deleteEc2Vpc).mockReset().mockRejectedValue(new Error('Delete load balancer web before deleting VPC vpc-1'))
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        render(
            <QueryClientProvider client={client}>
                <NetworkingPanel
                    cloud="aws"
                    runtimeReachable
                    resource={{cloud: 'aws', service: 'networking', type: 'vpc', id: 'vpc-1', name: 'vpc-1', region: 'us-east-1', createdAt: null, metadata: {}}}
                />
            </QueryClientProvider>,
        )

        fireEvent.click(await screen.findByRole('button', {name: 'Delete'}))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Delete'}))

        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Delete load balancer web before deleting VPC vpc-1'))
        expect(deleteEc2Vpc).toHaveBeenCalledExactlyOnceWith('vpc-1')
    })
})

describe('NetworkingPanel and the Resources table', () => {
    const listResources = vi.fn()

    /** Stands in for the Resources table above the panel: the Cloud Explorer list query, with a search and filters. */
    function ResourcesTable() {
        const accountId = useAccountId()
        const region = useRegion()
        useQuery({
            queryKey: [...cloudQueryKeys.explorer('aws', 'networking', accountId, region), '', {}],
            queryFn: () => listResources(),
        })
        return null
    }

    async function renderWithResourcesTable(firstList: () => Promise<unknown[]> = () => Promise.resolve([])) {
        listResources.mockReset().mockResolvedValue([]).mockImplementationOnce(firstList)
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        render(
            <QueryClientProvider client={client}>
                <ResourcesTable/>
                <NetworkingPanel
                    cloud="aws"
                    runtimeReachable
                    resource={{cloud: 'aws', service: 'networking', type: 'vpc', id: 'vpc-1', name: 'vpc-1', region: 'us-east-1', createdAt: null, metadata: {}}}
                />
            </QueryClientProvider>,
        )
        await screen.findByRole('button', {name: 'Delete'})
        await waitFor(() => expect(listResources).toHaveBeenCalledTimes(1))
    }

    it('refetches the Resources table after a VPC is created', async () => {
        vi.mocked(createEc2Vpc).mockReset().mockResolvedValue({vpcId: 'vpc-2', cidrBlock: '10.1.0.0/16', isDefault: false, tags: []})
        await renderWithResourcesTable()

        fireEvent.click(screen.getByRole('button', {name: 'Create VPCs'}))
        fireEvent.change(screen.getByRole('textbox', {name: 'IPv4 CIDR block'}), {target: {value: '10.1.0.0/16'}})
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Create'}))

        await waitFor(() => expect(listResources).toHaveBeenCalledTimes(2))
        expect(createEc2Vpc).toHaveBeenCalledExactlyOnceWith('10.1.0.0/16')
    })

    it('refetches the Resources table after a VPC is deleted', async () => {
        vi.mocked(deleteEc2Vpc).mockReset().mockResolvedValue(undefined)
        await renderWithResourcesTable()

        fireEvent.click(screen.getByRole('button', {name: 'Delete'}))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Delete'}))

        await waitFor(() => expect(listResources).toHaveBeenCalledTimes(2))
        expect(deleteEc2Vpc).toHaveBeenCalledExactlyOnceWith('vpc-1')
    })

    it('refetches the Resources table after a VPC wizard run fails, since its rollback can leave a VPC behind', async () => {
        vi.mocked(createVpcWizard).mockReset().mockRejectedValue(new Error('InvalidSubnet.Range'))
        await renderWithResourcesTable()

        fireEvent.click(screen.getByRole('button', {name: 'VPC Wizard'}))
        fireEvent.change(screen.getByRole('textbox', {name: 'Name'}), {target: {value: 'demo'}})
        fireEvent.click(screen.getByRole('button', {name: 'Create VPC'}))

        expect(await screen.findByText('InvalidSubnet.Range')).toBeInTheDocument()
        await waitFor(() => expect(listResources).toHaveBeenCalledTimes(2))
    })

    it('starts a new list request when a VPC changes while the first one is still loading', async () => {
        vi.mocked(createEc2Vpc).mockReset().mockResolvedValue({vpcId: 'vpc-2', cidrBlock: '10.1.0.0/16', isDefault: false, tags: []})
        await renderWithResourcesTable(() => new Promise(() => {}))

        fireEvent.click(screen.getByRole('button', {name: 'Create VPCs'}))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Create'}))

        await waitFor(() => expect(listResources).toHaveBeenCalledTimes(2))
    })
})

describe('NetworkingPanel routes', () => {
    const routeTable = {
        routeTableId: 'rtb-1', vpcId: 'vpc-1', associations: [], tags: [],
        routes: [
            {destinationCidrBlock: '10.0.0.0/16', gatewayId: 'local', state: 'active', origin: 'CreateRouteTable'},
            {destinationIpv6CidrBlock: '::/0', egressOnlyInternetGatewayId: 'eigw-1', state: 'active', origin: 'CreateRoute'},
        ],
    }

    async function renderRouteTable() {
        vi.mocked(listEc2RouteTables).mockResolvedValue([routeTable, {...routeTable, routeTableId: 'rtb-2'}])
        vi.mocked(listEc2InternetGateways).mockResolvedValue([{internetGatewayId: 'igw-1', attachments: [], tags: []}])
        vi.mocked(createEc2Route).mockReset().mockResolvedValue(undefined)
        vi.mocked(deleteEc2Route).mockReset().mockResolvedValue(undefined)
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        render(
            <QueryClientProvider client={client}>
                <NetworkingPanel cloud="aws" runtimeReachable/>
            </QueryClientProvider>,
        )
        fireEvent.click(await screen.findByText('rtb-1'))
        await screen.findByRole('textbox', {name: 'Destination CIDR'})
    }

    function enterRoute(destination: string) {
        fireEvent.change(screen.getByRole('textbox', {name: 'Destination CIDR'}), {target: {value: destination}})
        fireEvent.change(screen.getByRole('combobox', {name: 'Route target'}), {target: {value: 'igw-1'}})
    }

    it.each(['::/0', '2001:db8::/32'])('creates a route to %s by its IPv6 destination', async (destination) => {
        await renderRouteTable()
        enterRoute(destination)

        expect(screen.getByRole('button', {name: 'Add'})).toBeEnabled()
        fireEvent.click(screen.getByRole('button', {name: 'Add'}))

        await waitFor(() => expect(createEc2Route).toHaveBeenCalledExactlyOnceWith(
            'rtb-1', {destinationIpv6CidrBlock: destination, gatewayId: 'igw-1'},
        ))
    })

    it('creates a route to an IPv4 block by its IPv4 destination', async () => {
        await renderRouteTable()
        enterRoute('10.0.0.0/16')
        fireEvent.click(screen.getByRole('button', {name: 'Add'}))

        await waitFor(() => expect(createEc2Route).toHaveBeenCalledExactlyOnceWith(
            'rtb-1', {destinationCidrBlock: '10.0.0.0/16', gatewayId: 'igw-1'},
        ))
    })

    it('says why a destination that is not a CIDR cannot be added', async () => {
        await renderRouteTable()
        expect(screen.queryByText(/Enter an IPv4 or IPv6 CIDR/)).not.toBeInTheDocument()

        enterRoute('2001:db8::')

        expect(screen.getByRole('button', {name: 'Add'})).toBeDisabled()
        expect(screen.getByRole('textbox', {name: 'Destination CIDR'})).toHaveAccessibleDescription(/Enter an IPv4 or IPv6 CIDR/)
        expect(screen.getByRole('textbox', {name: 'Destination CIDR'})).toBeInvalid()

        enterRoute('2001:db8::/32')
        expect(screen.queryByText(/Enter an IPv4 or IPv6 CIDR/)).not.toBeInTheDocument()
    })

    it('names the route delete button and asks before deleting', async () => {
        await renderRouteTable()

        expect(screen.queryByRole('button', {name: 'Delete route 10.0.0.0/16'})).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', {name: 'Delete route ::/0'}))

        const dialog = screen.getByRole('dialog')
        expect(dialog).toHaveTextContent('Delete the route to "::/0" from rtb-1?')
        expect(deleteEc2Route).not.toHaveBeenCalled()

        fireEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(deleteEc2Route).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole('button', {name: 'Delete route ::/0'}))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Delete'}))

        await waitFor(() => expect(deleteEc2Route).toHaveBeenCalledExactlyOnceWith('rtb-1', '::/0'))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    function deleteIpv6Route() {
        fireEvent.click(screen.getByRole('button', {name: 'Delete route ::/0'}))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Delete'}))
    }

    it('does not show a failed delete under another route table selected afterwards', async () => {
        await renderRouteTable()
        vi.mocked(deleteEc2Route).mockRejectedValue(new Error('rtb-1 delete failed'))

        deleteIpv6Route()
        expect(await screen.findByText('rtb-1 delete failed')).toBeInTheDocument()

        fireEvent.click(screen.getByText('rtb-2'))
        expect(screen.getByRole('button', {name: 'Delete route ::/0'})).toBeInTheDocument()
        expect(screen.queryByText('rtb-1 delete failed')).not.toBeInTheDocument()
    })

    it('does not show a delete that fails after another route table is selected', async () => {
        await renderRouteTable()
        let failDelete = (_error: Error) => {}
        vi.mocked(deleteEc2Route).mockReturnValue(new Promise<void>((_resolve, reject) => { failDelete = reject }))

        deleteIpv6Route()
        await waitFor(() => expect(deleteEc2Route).toHaveBeenCalledExactlyOnceWith('rtb-1', '::/0'))
        fireEvent.click(screen.getByText('rtb-2'))
        await act(async () => { failDelete(new Error('rtb-1 delete failed')) })

        expect(screen.getByRole('button', {name: 'Delete route ::/0'})).toBeInTheDocument()
        expect(screen.queryByText('rtb-1 delete failed')).not.toBeInTheDocument()
    })

    it('keeps a failed delete on screen when a route is then added', async () => {
        await renderRouteTable()
        vi.mocked(deleteEc2Route).mockRejectedValue(new Error('delete failed'))

        deleteIpv6Route()
        expect(await screen.findByText('delete failed')).toBeInTheDocument()

        enterRoute('10.1.0.0/16')
        fireEvent.click(screen.getByRole('button', {name: 'Add'}))
        await waitFor(() => expect(screen.getByRole('textbox', {name: 'Destination CIDR'})).toHaveValue(''))

        expect(screen.getByText('delete failed')).toBeInTheDocument()
    })

    it('keeps a failed add on screen when a route is then deleted', async () => {
        await renderRouteTable()
        vi.mocked(createEc2Route).mockRejectedValue(new Error('add failed'))
        const routeTableLoads = vi.mocked(listEc2RouteTables).mock.calls.length

        enterRoute('10.1.0.0/16')
        fireEvent.click(screen.getByRole('button', {name: 'Add'}))
        expect(await screen.findByText('add failed')).toBeInTheDocument()

        deleteIpv6Route()
        await waitFor(() => expect(vi.mocked(listEc2RouteTables).mock.calls.length).toBeGreaterThan(routeTableLoads))

        expect(screen.getByText('add failed')).toBeInTheDocument()
    })
})

describe('NetworkingPanel account switch', () => {
    it('does not show the previous account\'s VPCs while the new account loads', async () => {
        const vpcA = {vpcId: 'vpc-a', cidrBlock: '10.40.0.0/16', isDefault: false, tags: []}
        vi.mocked(listEc2Vpcs).mockImplementation(() =>
            getAccountId() === DEFAULT_ACCOUNT_ID ? Promise.resolve([vpcA]) : new Promise(() => {}),
        )
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        render(
            <QueryClientProvider client={client}>
                <NetworkingPanel cloud="aws" runtimeReachable/>
            </QueryClientProvider>,
        )
        expect(await screen.findByText('10.40.0.0/16')).toBeInTheDocument()

        try {
            // What the account switcher does: switch, then refetch everything.
            act(() => {
                setAccountId('111111111111')
                void client.invalidateQueries()
            })

            expect(screen.queryByText('10.40.0.0/16')).not.toBeInTheDocument()
        } finally {
            setAccountId(DEFAULT_ACCOUNT_ID)
        }
    })
})

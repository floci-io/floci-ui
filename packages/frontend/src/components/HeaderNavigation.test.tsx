import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {Layout} from './Layout'
import {getRegion, setRegion} from '@/lib/regionStore'
import type {CloudProvider, CloudServiceDescriptor} from '@/types/cloud'

const {listClouds, listCloudServices, getCloudStatus} = vi.hoisted(() => ({
    listClouds: vi.fn(), listCloudServices: vi.fn(), getCloudStatus: vi.fn(),
}))
vi.mock('@/api/cloudProxyClient', async (original) => ({
    ...await original<typeof import('@/api/cloudProxyClient')>(),
    listClouds, listCloudServices, getCloudStatus,
}))
vi.mock('@/lib/useSidebar', () => ({
    useSidebar: () => ({collapsed: false, toggle: vi.fn(), toggleRef: {current: null}}),
}))

function services(cloud: CloudProvider): CloudServiceDescriptor[] {
    return [{cloud, service: 'storage', displayName: 'Storage', description: 'Objects.',
        availability: 'available', route: 'storage', iconKey: 'storage', group: 'Storage', order: 1},
    {cloud, service: 'dns', displayName: 'DNS', description: 'Not configured.',
        availability: 'coming_soon', route: 'dns', iconKey: 'dns', group: 'Networking', order: 2}]
}
function Page() {
    return <p>Selected {useLocation().pathname}</p>
}
function renderShell(path: string) {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
        <Routes><Route element={<Layout/>}><Route path="*" element={<Page/>}/></Route></Routes>
    </MemoryRouter></QueryClientProvider>)
}
beforeEach(() => {
    setRegion(null)
    listClouds.mockReset().mockResolvedValue([
        {id: 'aws', displayName: 'AWS', availability: 'available'},
        {id: 'azure', displayName: 'Azure', availability: 'available'},
        {id: 'gcp', displayName: 'GCP', availability: 'available'},
    ])
    listCloudServices.mockReset().mockImplementation(async (cloud: CloudProvider) => services(cloud))
    getCloudStatus.mockReset().mockImplementation(async (cloud: CloudProvider) => ({
        cloud, runtime: 'reachable', adapterRegistered: true,
        region: cloud === 'aws' ? getRegion() ?? 'us-east-1' : undefined,
    }))
})
afterEach(() => setRegion(null))

describe('Header cloud context', () => {
    it('shows a persisted AWS region and marks an explicit override', async () => {
        setRegion('eu-west-3')
        renderShell('/cloud-explorer/aws/storage')
        const context = screen.getByRole('group', {name: 'Cloud context'})
        expect(within(context).getByRole('button', {name: 'Switch AWS region eu-west-3'})).toHaveAttribute('data-override', 'true')
        expect(await within(context).findByRole('button', {name: 'Switch cloud, currently AWS'})).toBeInTheDocument()
    })
    it('keeps the region selection when another cloud hides its control', async () => {
        setRegion('eu-west-3')
        renderShell('/cloud-explorer/gcp/storage')
        expect(await screen.findByRole('button', {name: 'Switch cloud, currently GCP'})).toBeInTheDocument()
        expect(screen.queryByRole('button', {name: /Switch AWS region/})).not.toBeInTheDocument()
        expect(getRegion()).toBe('eu-west-3')
    })
    it('switches directly to the same available service', async () => {
        const user = userEvent.setup()
        renderShell('/cloud-explorer/aws/storage')
        await user.click(await screen.findByRole('button', {name: 'Switch cloud, currently AWS'}))
        await user.click(await screen.findByRole('option', {name: 'Azure'}))
        expect(await screen.findByText('Selected /cloud-explorer/azure/storage')).toBeInTheDocument()
        expect(screen.queryByRole('button', {name: /Switch AWS region/})).not.toBeInTheDocument()
    })
    it('falls back to the target console when that service is unavailable', async () => {
        const user = userEvent.setup()
        renderShell('/cloud-explorer/aws/dns')
        await user.click(await screen.findByRole('button', {name: 'Switch cloud, currently AWS'}))
        await user.click(await screen.findByRole('option', {name: 'Azure'}))
        expect(await screen.findByText('Selected /console/azure')).toBeInTheDocument()
    })
    it('does not let a late target catalog replace a page selected meanwhile', async () => {
        const user = userEvent.setup()
        let release!: (value: CloudServiceDescriptor[]) => void
        listCloudServices.mockImplementation((cloud: CloudProvider) => cloud === 'azure'
            ? new Promise((resolve) => {release = resolve}) : Promise.resolve(services(cloud)))
        renderShell('/cloud-explorer/aws/storage')
        await user.click(await screen.findByRole('button', {name: 'Switch cloud, currently AWS'}))
        await user.click(await screen.findByRole('option', {name: 'Azure'}))
        await user.click(screen.getByRole('link', {name: 'Activity'}))
        await act(async () => release(services('azure')))
        expect(screen.getByText('Selected /activity')).toBeInTheDocument()
    })
    it('hides unavailable nav entries until their group is opened', async () => {
        const user = userEvent.setup()
        renderShell('/console/aws')
        const nav = screen.getByRole('navigation', {name: 'Console'})
        expect(await within(nav).findByRole('link', {name: 'Storage'})).toBeInTheDocument()
        const unavailable = await within(nav).findByText('DNS')
        expect(unavailable).not.toBeVisible()
        expect(within(nav).queryByText('Networking')).not.toBeInTheDocument()
        await user.click(within(nav).getByText('Unavailable (1)'))
        await waitFor(() => expect(unavailable).toBeVisible())
        expect(within(nav).queryByRole('link', {name: 'DNS'})).not.toBeInTheDocument()
    })
})

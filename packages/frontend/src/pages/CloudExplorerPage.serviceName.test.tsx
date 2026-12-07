import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, screen} from '@testing-library/react'
import {MemoryRouter, Route, Routes} from 'react-router-dom'
import {expect, it, vi} from 'vitest'
import type {CloudServiceDescriptor} from '@/types/cloud'
import {CloudExplorerPage} from './CloudExplorerPage'

const {listCloudServices, listClouds} = vi.hoisted(() => ({
    listCloudServices: vi.fn(),
    listClouds: vi.fn(),
}))

vi.mock('@/api/cloudProxyClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/api/cloudProxyClient')>(),
    listCloudServices,
    listClouds,
}))

vi.mock('@/lib/useSidebar', () => ({
    useSidebar: () => ({collapsed: false, toggle: vi.fn(), toggleRef: {current: null}}),
}))

vi.mock('@/components/DynamicResourceView', () => ({
    DynamicResourceView: ({serviceDisplayName}: {serviceDisplayName?: string}) => (
        <p data-testid="inspector-service-name">{serviceDisplayName ?? '(none)'}</p>
    ),
}))

const storage: CloudServiceDescriptor = {
    cloud: 'aws',
    service: 'storage',
    displayName: 'Storage',
    description: 'Store and manage files and objects.',
    availability: 'available',
    route: 'storage',
    iconKey: 'storage',
    group: 'Storage',
    order: 1,
}

it('hands the catalog name, the one the nav and heading show, to the resource view', async () => {
    listCloudServices.mockResolvedValue([storage])
    listClouds.mockResolvedValue([])
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})

    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/cloud-explorer/aws/storage']}>
                <Routes>
                    <Route path="/cloud-explorer/:cloud/:service" element={<CloudExplorerPage/>}/>
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    )

    expect(await screen.findByText('Storage', {selector: '[data-testid="inspector-service-name"]'})).toBeInTheDocument()
})

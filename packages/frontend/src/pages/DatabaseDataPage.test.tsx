import {render, screen} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {MemoryRouter, Route, Routes} from 'react-router-dom'
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {getCloudResource} from '@/api/cloudProxyClient'
import {HttpError} from '@/api/HttpClient'
import {DatabaseDataPage} from '@/pages/DatabaseDataPage'

vi.mock('@/api/cloudProxyClient', () => ({getCloudResource: vi.fn()}))
vi.mock('@/api/queries/cloudQueries', () => ({
    useCloudServicesQuery: () => ({
        data: [{cloud: 'aws', service: 'database', displayName: 'DynamoDB', availability: 'available'}],
        isPending: false,
        isError: false,
    }),
    useCloudStatusQuery: () => ({data: {runtime: 'reachable'}, isPending: false, isError: false}),
    useCloudDisplayName: () => 'AWS',
}))

function renderPage() {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
    render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={['/cloud-explorer/aws/database/orders/data']}>
                <Routes>
                    <Route path="/cloud-explorer/:cloud/:service/:resourceId/data" element={<DatabaseDataPage/>}/>
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    )
}

describe('DatabaseDataPage', () => {
    beforeEach(() => vi.clearAllMocks())

    it('says a resource the runtime no longer has may have been deleted, with no Retry', async () => {
        vi.mocked(getCloudResource).mockRejectedValue(new HttpError(404, 'Not Found', {code: 'resource_not_found'}, '/api/clouds/aws/services/database/resources/orders'))
        renderPage()

        expect(await screen.findByRole('heading', {name: 'Resource not found'})).toBeInTheDocument()
        expect(screen.getByText(/orders is not in the runtime any more; it may have been deleted/)).toBeInTheDocument()
        expect(screen.queryByRole('button', {name: 'Retry'})).not.toBeInTheDocument()
        expect(screen.getByRole('link', {name: /Back to DynamoDB/})).toBeInTheDocument()
    })

    it('still offers Retry when the resource could not be read for another reason', async () => {
        vi.mocked(getCloudResource).mockRejectedValue(new HttpError(500, 'Internal Server Error', {}, '/api/clouds/aws/services/database/resources/orders'))
        renderPage()

        expect(await screen.findByRole('heading', {name: 'Unable to load resource'})).toBeInTheDocument()
        expect(screen.getByRole('button', {name: 'Retry'})).toBeInTheDocument()
    })
})

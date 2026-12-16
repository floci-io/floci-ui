import {beforeEach, describe, expect, it, vi} from 'vitest'
import {render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {GcpServiceAccountStateSection} from './GcpServiceAccountStateSection'
import {updateCloudResource} from '@/api/cloudProxyClient'
import {cloudQueryKeys} from '@/api/queries/cloudQueries'
import {getAccountId} from '@/lib/accountStore'
import {getRegion} from '@/lib/regionStore'
import type {CloudResource} from '@/types/resource'

vi.mock('@/api/cloudProxyClient', () => ({updateCloudResource: vi.fn()}))
const resource: CloudResource = {id: 'worker@floci-local.iam.gserviceaccount.com', name: 'worker', cloud: 'gcp', service: 'identity', type: 'serviceAccount', region: null, createdAt: null, status: 'ENABLED', metadata: {disabled: false}}
function setup(status = 'ENABLED', reachable = true) {
    const client = new QueryClient({defaultOptions: {mutations: {retry: false}}})
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    render(<QueryClientProvider client={client}><GcpServiceAccountStateSection resource={{...resource, status}} runtimeReachable={reachable} /></QueryClientProvider>)
    return invalidate
}
beforeEach(() => { vi.mocked(updateCloudResource).mockReset(); vi.mocked(updateCloudResource).mockResolvedValue(resource) })
describe('service account state control', () => {
    it('disables the account and refreshes list and inspector', async () => {
        const invalidate = setup()
        await userEvent.click(screen.getByRole('button', {name: 'Disable service account'}))
        await waitFor(() => expect(updateCloudResource).toHaveBeenCalledWith('gcp', 'identity', resource.id, {disabled: true}))
        await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2))
    })
    it('enables a disabled account', async () => {
        setup('DISABLED')
        await userEvent.click(screen.getByRole('button', {name: 'Enable service account'}))
        await waitFor(() => expect(updateCloudResource).toHaveBeenCalledWith('gcp', 'identity', resource.id, {disabled: false}))
    })
    it('cannot run while the runtime is unreachable', () => {
        setup('ENABLED', false)
        expect(screen.getByRole('button', {name: 'Disable service account'})).toBeDisabled()
        expect(updateCloudResource).not.toHaveBeenCalled()
    })
    it('cannot guess an unknown state', () => {
        setup('UNKNOWN')
        expect(screen.getByRole('button')).toBeDisabled()
    })
    it('shows the runtime error', async () => {
        vi.mocked(updateCloudResource).mockRejectedValue(new Error('Runtime unavailable'))
        setup()
        await userEvent.click(screen.getByRole('button'))
        expect(await screen.findByRole('alert')).toHaveTextContent('Runtime unavailable')
    })
})

it('seeds returned account state in list and inspector caches before revalidation', async () => {
    const client = new QueryClient()
    const detailKey = cloudQueryKeys.explorerResource('gcp', 'identity', getAccountId(), getRegion(), resource.id)
    const listKey = [...cloudQueryKeys.explorer('gcp', 'identity', getAccountId(), getRegion()), '', {}]
    client.setQueryData(detailKey, resource)
    client.setQueryData(listKey, [resource])
    const updated = {...resource, status: 'DISABLED', metadata: {disabled: true}}
    vi.mocked(updateCloudResource).mockResolvedValue(updated)
    render(<QueryClientProvider client={client}><GcpServiceAccountStateSection resource={resource} runtimeReachable /></QueryClientProvider>)
    await userEvent.click(screen.getByRole('button', {name: 'Disable service account'}))
    await waitFor(() => expect(client.getQueryData(detailKey)).toEqual(updated))
    expect(client.getQueryData(listKey)).toEqual([updated])
})

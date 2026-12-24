import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {LogsQueryPanel} from './LogsQueryPanel'
import {setRegion} from '@/lib/regionStore'
import type {CloudResource, LogsInsightsQueryResult} from '@/types/resource'

const {queryLogs, queryLogsAcrossGroups} = vi.hoisted(() => ({
    queryLogs: vi.fn(), queryLogsAcrossGroups: vi.fn(),
}))
vi.mock('@/api/cloudProxyClient', () => ({queryLogs, queryLogsAcrossGroups}))
const groups = [{id: '/old-region', name: '/old-region'}] as CloudResource[]
const result: LogsInsightsQueryResult = {queryId: 'old-query', status: 'Complete', rows: [{'@message': 'old-region-result'}]}
function renderPanel(single = false) {
    const client = new QueryClient({defaultOptions: {mutations: {retry: false}}})
    return render(<QueryClientProvider client={client}><LogsQueryPanel cloud="aws" runtimeReachable
        {...(single ? {logGroupName: '/same-name'} : {allLogGroups: groups})}/></QueryClientProvider>)
}
beforeEach(() => {
    setRegion('us-east-1')
    queryLogs.mockReset().mockResolvedValue(result)
    queryLogsAcrossGroups.mockReset().mockResolvedValue(result)
})
afterEach(async () => {
    await act(async () => {setRegion(null)})
})

for (const single of [false, true]) {
    it(`clears ${single ? 'single-group' : 'cross-group'} results when the region changes`, async () => {
        const user = userEvent.setup()
        renderPanel(single)
        await user.click(await screen.findByRole('button', {name: 'Run query'}))
        expect(await screen.findByText('old-region-result')).toBeInTheDocument()
        await act(async () => {setRegion('eu-west-3')})
        expect(screen.queryByText('old-region-result')).not.toBeInTheDocument()
    })
}

it('aborts a pending query and resets group filters on a region change', async () => {
    const user = userEvent.setup()
    let finish!: (value: LogsInsightsQueryResult) => void
    let signal!: AbortSignal
    queryLogsAcrossGroups.mockImplementation((_cloud, _input, pendingSignal) => {
        signal = pendingSignal
        return new Promise((resolve) => {finish = resolve})
    })
    renderPanel()
    await user.type(screen.getByRole('textbox', {name: 'Filter log groups by name prefix'}), '/old')
    await user.click(await screen.findByRole('button', {name: 'Run query'}))
    await waitFor(() => expect(queryLogsAcrossGroups).toHaveBeenCalledOnce())
    await act(async () => {setRegion('eu-west-3')})
    expect(signal?.aborted).toBe(true)
    expect(screen.getByRole('textbox', {name: 'Filter log groups by name prefix'})).toHaveValue('')
    await act(async () => {finish(result)})
    expect(screen.queryByText('old-region-result')).not.toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Run query'})).toBeEnabled()
})

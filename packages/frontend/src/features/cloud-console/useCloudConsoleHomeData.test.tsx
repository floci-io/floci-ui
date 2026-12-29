import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react'
import type {ReactNode} from 'react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {getCloudStatus, listCloudResourceCounts, listCloudServices} from '@/api/cloudProxyClient'
import {setRegion} from '@/lib/regionStore'
import type {CloudResourceCount, CloudServiceDescriptor, CloudStatus} from '@/types/cloud'
import {useCloudConsoleHomeData} from './useCloudConsoleHomeData'

vi.mock('@/api/cloudProxyClient', () => ({
    getCloudStatus: vi.fn(),
    listCloudResourceCounts: vi.fn(),
    listCloudServices: vi.fn(),
}))

const serverless: CloudServiceDescriptor = {
    cloud: 'aws',
    service: 'serverless',
    displayName: 'Lambda',
    description: 'Functions',
    availability: 'available',
    route: 'serverless',
    iconKey: 'serverless',
    group: 'Compute',
    order: 1,
}

const status: CloudStatus = {
    cloud: 'aws',
    adapterRegistered: true,
    runtime: 'reachable',
    endpoint: 'http://localhost:4566',
    checkedAt: '2026-11-26T00:00:00Z',
    error: null,
}

function counts(count: number): CloudResourceCount[] {
    return [{cloud: 'aws', service: 'serverless', count}]
}

describe('useCloudConsoleHomeData', () => {
    let queryClient: QueryClient

    beforeEach(() => {
        vi.clearAllMocks()
        setRegion('us-east-1')
        queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
        vi.mocked(listCloudServices).mockResolvedValue([serverless])
        vi.mocked(getCloudStatus).mockResolvedValue(status)
    })

    afterEach(() => {
        queryClient.clear()
        setRegion(null)
    })

    function wrapper({children}: {children: ReactNode}) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    }

    it('marks a service as count unavailable when the aggregate count reports an error', async () => {
        vi.mocked(listCloudResourceCounts).mockResolvedValue([
            {cloud: 'aws', service: 'serverless', error: 'Some rows could not be read.'},
        ])

        const {result} = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})

        await waitFor(() => expect(result.current.serviceCards[0]?.countError).toBe(true))
        expect(result.current.serviceCards[0]?.meta).toBe('count unavailable')
        expect(result.current.serviceCards[0]?.count).toBeUndefined()
        expect(result.current.resourceCount).toBe(0)
        expect(result.current.resourceCountErrorCount).toBe(1)
    })

    it('does not show the previous region counts after a region switch', async () => {
        vi.mocked(listCloudResourceCounts).mockResolvedValue(counts(3))
        const first = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})
        await waitFor(() => expect(first.result.current.resourceCount).toBe(3))
        first.unmount()

        let resolveEu: (rows: CloudResourceCount[]) => void = () => {}
        vi.mocked(listCloudResourceCounts).mockImplementation(
            () => new Promise<CloudResourceCount[]>((resolve) => { resolveEu = resolve }),
        )
        setRegion('eu-central-1')

        const second = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})
        await waitFor(() => expect(listCloudResourceCounts).toHaveBeenCalledTimes(2))
        expect(second.result.current.resourceCount).toBe(0)
        expect(second.result.current.serviceCards[0]?.count).toBeUndefined()

        resolveEu(counts(1))
        await waitFor(() => expect(second.result.current.resourceCount).toBe(1))
        expect(second.result.current.serviceCards[0]?.count).toBe(1)
    })

    it('keeps each region cached, so switching back shows its counts at once', async () => {
        vi.mocked(listCloudResourceCounts).mockResolvedValue(counts(1))
        const first = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})
        await waitFor(() => expect(first.result.current.resourceCount).toBe(1))
        first.unmount()

        vi.mocked(listCloudResourceCounts).mockResolvedValue(counts(0))
        setRegion('eu-central-1')
        const second = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})
        await waitFor(() => expect(listCloudResourceCounts).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(second.result.current.resourceCount).toBe(0))
        second.unmount()

        setRegion('us-east-1')
        const third = renderHook(() => useCloudConsoleHomeData('aws'), {wrapper})
        expect(third.result.current.resourceCount).toBe(1)
    })
})

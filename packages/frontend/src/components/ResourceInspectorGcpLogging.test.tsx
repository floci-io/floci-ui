import {describe, expect, it, vi} from 'vitest'
import {render, screen} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {ResourceInspector} from './ResourceInspector'
import type {CloudResource} from '@/types/resource'
vi.mock('@/components/GcpLogsPanel', () => ({GcpLogsPanel: () => <section aria-label="Cloud Logging entries">Log entries</section>}))
const resource: CloudResource = {id: 'projects/floci-local/logs/app', name: 'app', cloud: 'gcp', service: 'logs', type: 'log-group', region: null, createdAt: null, metadata: {}}
function show(type: string) {
    render(<QueryClientProvider client={new QueryClient()}><ResourceInspector resource={{...resource, type}} runtimeReachable /></QueryClientProvider>)
}
describe('Cloud Logging inspector resource kinds', () => {
    it('keeps the entries panel for a log', async () => {
        show('log-group')
        expect(await screen.findByRole('region', {name: 'Cloud Logging entries'})).toBeInTheDocument()
    })
    it('does not try to read log entries for a sink', () => {
        show('log-sink')
        expect(screen.queryByRole('region', {name: 'Cloud Logging entries'})).not.toBeInTheDocument()
    })
})

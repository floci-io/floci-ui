import {render, screen} from '@testing-library/react'
import {describe, expect, it} from 'vitest'
import {SageMakerDashboardPanel} from '@/components/SageMakerDashboardPanel'

describe('SageMakerDashboardPanel', () => {
    it('says Never before the first fetch, when React Query reports 0', () => {
        render(<SageMakerDashboardPanel resources={[]} isRefreshing={false} updatedAt={0} onRefresh={() => {}}/>)
        expect(screen.getByText(/Last updated/)).toHaveTextContent('Last updatedNever')
        expect(screen.queryByText(/1970/)).not.toBeInTheDocument()
    })
})

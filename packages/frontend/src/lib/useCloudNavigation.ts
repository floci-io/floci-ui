import {useEffect, useRef} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {useLocation, useNavigate} from 'react-router-dom'
import {cloudServicesQueryOptions} from '@/api/queries/cloudQueries'
import {explorerServiceOf, serviceRouteOf} from '@/lib/explorerRoute'
import type {CloudProvider} from '@/types/cloud'

/** Keep the current service when switching clouds, without letting a late catalog change the next page. */
export function useCloudNavigation() {
    const navigate = useNavigate()
    const location = useLocation()
    const queryClient = useQueryClient()
    const latestChoice = useRef(0)

    useEffect(() => () => {
        latestChoice.current += 1
    }, [location.pathname])

    return async (nextCloud: CloudProvider) => {
        const choice = ++latestChoice.current
        const from = location.state as {fromCloudExplorer?: boolean; fromService?: string} | null
        const service = explorerServiceOf(location.pathname)
            ?? (from?.fromCloudExplorer ? from.fromService : undefined)
        let target = `/console/${nextCloud}`
        if (service) {
            const services = await queryClient.fetchQuery(cloudServicesQueryOptions(nextCloud)).catch(() => undefined)
            const match = services?.find((item) => item.service === service && item.availability === 'available')
            if (match) target = serviceRouteOf(nextCloud, match)
        }
        if (choice === latestChoice.current) navigate(target)
    }
}

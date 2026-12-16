import {useMemo} from 'react'
import {useQueries} from '@tanstack/react-query'
import {listCloudResources} from '@/api/cloudProxyClient'
import {
    cloudQueryKeys,
    useCloudQueryScope,
    useCloudServicesQuery,
    useCloudStatusQuery,
} from '@/api/queries/cloudQueries'
import {serviceIcon} from '@/components/serviceIcons'
import {
    resourceDetailFor,
    runtimeClassFor,
    runtimeDetailFor,
    runtimeEndpointLabel,
    runtimeLabelFor,
    serviceMetaLabel,
} from './cloudConsoleHome.utils'
import type {CloudProvider} from '@/types/cloud'
import type {CloudResource} from '@/types/resource'
import type {ConsoleServiceCard} from './types'

/**
 * Console home is driven entirely by `GET /clouds/:cloud/services`.
 *
 * It previously hardcoded three resource queries, spliced in a Secrets Manager
 * card for AWS with a hardcoded "available", and appended two permanent
 * placeholder cards — so it could disagree with both the sidebar and the API.
 */
export function useCloudConsoleHomeData(cloud: CloudProvider) {
    const servicesQuery = useCloudServicesQuery(cloud)
    const statusQuery = useCloudStatusQuery(cloud)
    const status = statusQuery.data
    const scope = useCloudQueryScope(cloud)
    const services = useMemo(() => servicesQuery.data ?? [], [servicesQuery.data])

    // Availability is derived from adapter registration, so an available service
    // always has the generic list endpoint. Route shape only decides where the
    // card links, not whether it can be counted -- a legacy absolute-route page
    // (AWS Secrets Manager) is still counted through its adapter.
    const countable = useMemo(
        () => services.filter((service) => service.availability === 'available'),
        [services],
    )

    const runtimeReachable = status?.runtime === 'reachable'
    const countQueries = useQueries({
        queries: countable.map((service) => ({
            queryKey: cloudQueryKeys.resources(cloud, service.service, scope),
            queryFn: ({signal}: {signal?: AbortSignal}) =>
                listCloudResources(cloud, service.service, undefined, signal),
            enabled: runtimeReachable,
            staleTime: 30_000,
        })),
    })

    const countsByService = useMemo(() => {
        const map = new Map<string, {count?: number; isLoading: boolean; isError: boolean; isIncomplete: boolean}>()
        countable.forEach((service, index) => {
            const query = countQueries[index]
            map.set(service.service, {
                count: query?.data?.length,
                isLoading: query?.isLoading ?? false,
                isError: query?.isError ?? false,
                isIncomplete: listIsIncomplete(query?.data),
            })
        })
        return map
    }, [countable, countQueries])

    const serviceCards = useMemo<ConsoleServiceCard[]>(
        () =>
            services.map((service): ConsoleServiceCard => {
                const counts = countsByService.get(service.service)
                const isLegacyPage = service.route.startsWith('/')
                return {
                    id: service.service,
                    label: service.displayName,
                    description: service.description ?? '',
                    status: service.availability,
                    count: counts?.count,
                    icon: serviceIcon(service.iconKey),
                    route:
                        service.availability === 'available'
                            ? isLegacyPage
                                ? service.route
                                : `/cloud-explorer/${cloud}/${service.route}`
                            : undefined,
                    meta:
                        service.availability === 'available'
                            ? isLegacyPage
                                ? 'open service'
                                : serviceMetaLabel(status, counts?.isLoading ?? false, 'resources', counts?.isIncomplete)
                            : 'coming soon',
                }
            }),
        [cloud, countsByService, services, status],
    )

    const resourcesLoading = countQueries.some((query) => query.isLoading)
    const resourcesError = countQueries.some((query) => query.isError)
    const resourcesIncomplete = countQueries.some((query) => listIsIncomplete(query.data))
    const resourceCount = countQueries.reduce((total, query) => total + (query.data?.length ?? 0), 0)
    const activeServices = services.filter((service) => service.availability === 'available').length

    return {
        status,
        runtimeLabel: runtimeEndpointLabel(status),
        runtimeState: runtimeLabelFor(status, statusQuery.isLoading),
        runtimeClass: runtimeClassFor(status, statusQuery.isLoading),
        runtimeDetail: status?.error ?? status?.hint ?? runtimeDetailFor(cloud, status),
        activeServices,
        // Counted rather than asserted: the old copy claimed a fixed service list.
        activeServicesDetail: servicesQuery.isSuccess
            ? `${activeServices} of ${services.length} services available`
            : 'Loading services',
        resourceCount,
        resourceDetail: resourceDetailFor(status, statusQuery.isLoading, resourcesLoading, resourcesError, resourcesIncomplete),
        serviceCards,
    }
}

/** A list is a lower bound when an adapter says rows under one of its resources are missing. */
function listIsIncomplete(resources: CloudResource[] | undefined): boolean {
    return resources?.some((resource) => Boolean(resource.incompleteListing)) ?? false
}

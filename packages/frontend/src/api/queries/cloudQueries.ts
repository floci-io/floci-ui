import {useMemo} from 'react'
import {useQuery} from '@tanstack/react-query'
import {
    getCloudServiceStatus,
    getCloudStatus,
    listCloudResourceCounts,
    listCloudResources,
    listCloudServices,
    listClouds,
} from '@/api/cloudProxyClient'
import {useAccountId} from '@/lib/accountStore'
import {useRegion} from '@/lib/regionStore'
import type {CloudProvider, CloudServiceDescriptor, CloudServiceType, CloudStatus} from '@/types/cloud'

/** The account and region a cloud's data is cached under; empty for a cloud that has neither. */
export type CloudQueryScope = readonly [] | readonly [accountId: string, region: string | null]

/**
 * Floci isolates AWS resources per account and region, so AWS data is cached under
 * both, as the EC2 queries are. They go last: a key without them still matches every
 * account's and region's copy by prefix. Azure, GCP and OCI adapters are
 * account-neutral and ignore the AWS region, so their data is cached once.
 */
export function useCloudQueryScope(cloud: CloudProvider | undefined): CloudQueryScope {
    const accountId = useAccountId()
    const region = useRegion()
    return useMemo(() => cloudQueryScope(cloud, accountId, region), [cloud, accountId, region])
}

/** The scope a cloud's data is cached under, for an account and region captured earlier. */
export function cloudQueryScope(cloud: CloudProvider | undefined, accountId: string, region: string | null): CloudQueryScope {
    return cloud === 'aws' ? [accountId, region] : []
}

/**
 * Whether a query key is a Cloud Explorer list of this cloud's service, in any
 * account and region: the scope comes before the cloud, so a prefix cannot say it.
 */
export function isExplorerListKey(queryKey: readonly unknown[], cloud: CloudProvider, service: CloudServiceType): boolean {
    if (queryKey[0] !== 'cloud-resources') return false
    const offset = cloud === 'aws' ? 3 : 1
    return queryKey[offset] === cloud && queryKey[offset + 1] === service
}

/**
 * Shared cloud queries.
 *
 * These live under api/ rather than in a feature folder because the app shell
 * (nav, connection indicator) needs them as much as the console home does.
 * Key strings are unchanged so existing caches still share.
 */
export const cloudQueryKeys = {
    clouds: ['clouds'] as const,
    services: (cloud: CloudProvider) => ['cloud-services', cloud] as const,
    status: (cloud: CloudProvider) => ['cloud-status', cloud] as const,
    serviceStatus: (cloud: CloudProvider, service: CloudServiceType) =>
        ['cloud-service-status', cloud, service] as const,
    resources: (cloud: CloudProvider, service: CloudServiceType, scope: CloudQueryScope = []) =>
        ['cloud-console-resources', cloud, service, ...scope] as const,
    /**
     * A Cloud Explorer list. The list query appends its search and filters, so this
     * key, used to invalidate, matches every search of the service.
     */
    explorer: (cloud: CloudProvider, service: CloudServiceType, accountId: string, region: string | null) =>
        ['cloud-resources', ...cloudQueryScope(cloud, accountId, region), cloud, service] as const,
    /** One resource's detail; without an id, every resource of the service. */
    explorerResource: (cloud: CloudProvider, service: CloudServiceType, accountId: string, region: string | null, id?: string) =>
        ['cloud-resource', ...cloudQueryScope(cloud, accountId, region), cloud, service, ...(id === undefined ? [] : [id])] as const,
    resourceCounts: (cloud: CloudProvider, scope: CloudQueryScope = []) =>
        ['cloud-resource-counts', cloud, ...scope] as const,
}

export function useCloudsQuery() {
    return useQuery({
        queryKey: cloudQueryKeys.clouds,
        queryFn: ({signal}) => listClouds(signal),
    })
}

/** The cloud's name as the server spells it, or its id in capitals while that loads. */
export function useCloudDisplayName(cloud: CloudProvider): string {
    const {data} = useCloudsQuery()
    return data?.find((item) => item.id === cloud)?.displayName ?? cloud.toUpperCase()
}

/** The service catalog of one cloud, shared by the nav and anything that fetches it on demand. */
export function cloudServicesQueryOptions(cloud: CloudProvider) {
    return {
        queryKey: cloudQueryKeys.services(cloud),
        queryFn: ({signal}: {signal: AbortSignal}) => listCloudServices(cloud, signal),
        // The catalog only changes when the API restarts, so this is effectively
        // free on every navigation while still driving the whole nav.
        staleTime: 60_000,
    }
}

export function useCloudServicesQuery(cloud: CloudProvider) {
    return useQuery(cloudServicesQueryOptions(cloud))
}

export function useCloudStatusQuery(cloud: CloudProvider, options: {refetchInterval?: number} = {}) {
    return useQuery({
        queryKey: cloudQueryKeys.status(cloud),
        queryFn: ({signal}) => getCloudStatus(cloud, signal),
        refetchInterval: options.refetchInterval ?? 10_000,
    })
}

/** Health of the single service being viewed, rather than of the whole cloud. */
export function useCloudServiceStatusQuery(
    cloud: CloudProvider,
    service: CloudServiceType,
    options: {enabled?: boolean} = {},
) {
    return useQuery({
        queryKey: cloudQueryKeys.serviceStatus(cloud, service),
        queryFn: ({signal}) => getCloudServiceStatus(cloud, service, signal),
        refetchInterval: 10_000,
        enabled: options.enabled ?? true,
    })
}

export function useCloudConsoleResourcesQuery({
    cloud,
    service,
    services,
    status,
}: {
    cloud: CloudProvider
    service: CloudServiceType
    services?: CloudServiceDescriptor[]
    status?: CloudStatus
}) {
    const scope = useCloudQueryScope(cloud)
    return useQuery({
        queryKey: cloudQueryKeys.resources(cloud, service, scope),
        queryFn: ({signal}) => listCloudResources(cloud, service, undefined, signal),
        enabled: hasAvailableService(services, service) && status?.runtime === 'reachable',
    })
}

export function useCloudResourceCountsQuery(cloud: CloudProvider, enabled = true) {
    const scope = useCloudQueryScope(cloud)
    return useQuery({
        queryKey: cloudQueryKeys.resourceCounts(cloud, scope),
        queryFn: ({signal}) => listCloudResourceCounts(cloud, signal),
        enabled,
        staleTime: 30_000,
        refetchInterval: 30_000,
        refetchOnWindowFocus: true,
    })
}

function hasAvailableService(services: CloudServiceDescriptor[] | undefined, service: CloudServiceType): boolean {
    return services?.some((item) => item.service === service && item.availability === 'available') ?? false
}

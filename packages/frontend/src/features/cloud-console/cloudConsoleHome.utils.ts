import type {CloudProvider, CloudStatus} from '@/types/cloud'

export function runtimeEndpointLabel(status?: CloudStatus): string {
    return status?.endpoint ?? 'Unknown endpoint'
}

export function runtimeLabelFor(status: CloudStatus | undefined, loading: boolean): string {
    if (loading) return 'Checking runtime'
    if (!status) return 'Unknown'
    if (status.runtime === 'reachable') return 'Runtime reachable'
    if (status.runtime === 'unavailable') return 'Runtime unavailable'
    return 'Coming soon'
}

export function runtimeClassFor(status: CloudStatus | undefined, loading: boolean): 'ready' | 'pending' | 'unavailable' {
    if (loading || !status || status.runtime === 'coming_soon') return 'pending'
    return status.runtime === 'reachable' ? 'ready' : 'unavailable'
}

export function runtimeDetailFor(cloud: CloudProvider, status?: CloudStatus): string {
    if (status?.runtime === 'reachable') return 'Connected to the local emulator'
    if (status?.runtime === 'unavailable') return 'Start the selected runtime to load resources'
    if (cloud === 'gcp') return 'Waiting for Floci-GCP runtime status'
    if (cloud === 'oci') return 'Waiting for Floci-OCI runtime status'
    return 'Waiting for runtime status'
}

export function resourceDetailFor(
    status: CloudStatus | undefined,
    statusLoading: boolean,
    resourcesLoading: boolean,
    resourcesErrorCount: number,
    resourcesIncomplete = false,
): string {
    if (statusLoading) return 'Waiting for runtime status'
    if (status?.runtime === 'unavailable') return 'Blocked until runtime is reachable'
    if (status?.runtime === 'coming_soon') return 'Not available in this emulator yet'
    if (resourcesLoading && resourcesErrorCount > 0) {
        return `Loading resources; ${resourcesErrorCount} service${resourcesErrorCount === 1 ? '' : 's'} failed`
    }
    if (resourcesLoading) return 'Loading resources'
    if (resourcesErrorCount > 0) {
        return `Failed to load ${resourcesErrorCount} service${resourcesErrorCount === 1 ? '' : 's'}`
    }
    if (resourcesIncomplete) return 'Some resources could not be read'
    return 'Resources across available services'
}

export function serviceMetaLabel(status: CloudStatus | undefined, loading: boolean, label: string, incomplete = false): string {
    if (status?.runtime === 'unavailable') return 'runtime unavailable'
    if (status?.runtime === 'coming_soon') return 'coming soon'
    if (loading) return `loading ${label}`
    if (incomplete) return `${label}, list incomplete`
    return label
}

export function adapterLabel(cloud: CloudProvider, status?: CloudStatus): string {
    if (!status?.adapterRegistered) return 'Coming soon'
    return `${cloud.toUpperCase()} Adapter`
}

export function runtimeName(cloud: CloudProvider): string {
    if (cloud === 'aws') return 'Floci AWS Core'
    if (cloud === 'azure') return 'Floci-AZ'
    if (cloud === 'oci') return 'Floci-OCI'
    return 'Floci-GCP'
}

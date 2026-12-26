export type CloudProvider = 'aws' | 'azure' | 'gcp' | 'oci'
export type CloudAvailability = 'available' | 'coming_soon'

export type KnownCloudServiceType =
    | 'storage'
    | 'k8s'
    | 'database'
    | 'compute'
    | 'networking'
    | 'serverless'
    | 'containers'
    | 'messaging'
    | 'events'
    | 'secrets'
    | 'logs'
    | 'iac'
    | 'configuration'
    | 'email'
    | 'scheduler'
    | 'tasks'
    | 'workflows'

/**
 * Deliberately open where the API's own type is closed.
 *
 * The service catalog lives on the server, so a newly registered service must be
 * able to appear in the UI without a frontend type edit. The known literals are
 * kept for autocompletion and so existing `service === 'compute'` comparisons
 * keep type-checking.
 */
export type CloudServiceType = KnownCloudServiceType | (string & {})

export type ServiceGroup =
    | 'Compute'
    | 'Storage'
    | 'Databases'
    | 'Networking'
    | 'Integration'
    | 'Provisioning'
    | 'Security'
    | 'Observability'

export interface CloudDescriptor {
    id: CloudProvider
    displayName: string
    availability: CloudAvailability
    /** The cloud the console opens on. Absent from servers that predate it. */
    default?: boolean
}

/** Everything the nav needs to render a service, supplied by the server. */
export interface CloudServiceDescriptor {
    cloud: CloudProvider
    service: CloudServiceType
    displayName: string
    description: string
    docsUrl?: string
    availability: CloudAvailability
    /** Why the service is unavailable; always present when coming_soon. */
    reason?: string
    /** Route slug, or an absolute path for a page outside Cloud Explorer. */
    route: string
    iconKey: string
    group: ServiceGroup
    order: number
    /** Its resources belong to no region on this cloud, so the region picked does not narrow its list. */
    global?: boolean
}

export type RuntimeReachability = 'reachable' | 'unavailable' | 'coming_soon'

export interface CloudStatus {
    cloud: CloudProvider
    adapterRegistered: boolean
    runtime: RuntimeReachability
    endpoint: string | null
    checkedAt: string
    error: string | null
    /** Set while the runtime is reachable but should be upgraded, e.g. it predates `/_floci/health`. */
    hint?: string
    /** AWS only: the region the request was served in. */
    region?: string
    services?: CloudServiceStatus[]
}

export interface CloudServiceStatus {
    cloud: CloudProvider
    service: CloudServiceType
    adapterRegistered: boolean
    runtime: RuntimeReachability
    endpoint: string | null
    checkedAt: string
    latencyMs: number | null
    error: string | null
    /** Mapped error code, so "not implemented" reads differently from "down". */
    errorCode: string | null
}

export interface CloudResourceCount {
    cloud: CloudProvider
    service: CloudServiceType
    count?: number
    error?: string
}

import type {CloudProvider, CloudServiceDescriptor} from '@/types/cloud'

/** The service an explorer route shows (`/cloud-explorer/aws/messaging` gives `messaging`). */
export function explorerServiceOf(pathname: string): string | undefined {
    return pathname.match(/^\/cloud-explorer\/[^/]+\/([^/?#]+)/)?.[1]
}

/**
 * Where a service opens: its route under Cloud Explorer, or an absolute path for a
 * page outside it (AWS Secrets Manager lives at /secretsmanager).
 */
export function serviceRouteOf(cloud: CloudProvider, service: Pick<CloudServiceDescriptor, 'route'>): string {
    return service.route.startsWith('/') ? service.route : `/cloud-explorer/${cloud}/${service.route}`
}

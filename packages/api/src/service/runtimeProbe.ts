import type {CloudProvider} from '../cloud-spi/types'
import {azureEndpoint} from '../azure'
import {gcpEndpoint} from '../gcp'
import {ociEndpoint} from '../oci'
import {cloudEndpoint} from './endpoints'
import {cloudHealthProbe, probeFlociHealth, type FlociHealthResult} from './flociHealth'

/**
 * Liveness probes per runtime.
 *
 * Cloud status used to be inferred from whether the *storage* adapter could list,
 * which meant a cloud whose storage worked reported "reachable" no matter what
 * else was broken, and a cloud with no storage adapter reported "coming_soon"
 * even when its runtime was up. These probe the runtime itself.
 */
export type RuntimeProbe = () => Promise<FlociHealthResult | void>

/**
 * Every runtime answers the control-plane `/_floci/health`. Floci-GCP images
 * before 0.14.0 and Floci-OCI images before 0.7.0 answer only their legacy
 * `/_floci-<cloud>/health`; the probe falls back to it and returns an upgrade hint.
 */
export const runtimeProbes: Record<CloudProvider, RuntimeProbe> = {
    aws: () => probeFlociHealth(cloudHealthProbe('aws', awsEndpoint())),
    azure: () => probeFlociHealth(cloudHealthProbe('azure', azureEndpoint())),
    gcp: () => probeFlociHealth(cloudHealthProbe('gcp', gcpEndpoint())),
    oci: () => probeFlociHealth(cloudHealthProbe('oci', ociEndpoint())),
}

export function endpointFor(cloud: CloudProvider): string | null {
    if (cloud === 'aws') return awsEndpoint()
    if (cloud === 'azure') return azureEndpoint()
    if (cloud === 'gcp') return gcpEndpoint()
    if (cloud === 'oci') return ociEndpoint()
    return null
}

export function awsEndpoint(): string {
    return cloudEndpoint('aws')
}

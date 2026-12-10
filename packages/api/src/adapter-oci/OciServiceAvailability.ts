import {RuntimeError} from '../cloud-spi/errors'
import type {CloudServiceDescriptorOverride} from '../cloud-spi/types'
import type {OciRuntimeClient} from '../oci'
import {LEGACY_HEALTH, readFlociHealth} from '../service/flociHealth'

export class OciServiceAvailability {
    private support: {at: number; available: boolean} | null = null
    constructor(private readonly client: OciRuntimeClient, private readonly service: string, private readonly displayName: string) {}
    async resolve(): Promise<CloudServiceDescriptorOverride> {
        if (!this.support || Date.now() - this.support.at > 5000) {
            let available = true
            try {
                const health = await readFlociHealth<{services?: Record<string, unknown>}>(async path => {
                    const response = await this.client.fetch(path, {signal: AbortSignal.timeout(2000)}, {allowErrorStatus: true})
                    if (!response) throw new RuntimeError('OCI returned no health response')
                    return response
                }, LEGACY_HEALTH.oci)
                if (health?.services) available = health.services[this.service] === 'running'
            } catch { /* Reachability belongs to the shared runtime probe. */ }
            this.support = {at: Date.now(), available}
        }
        return this.support.available ? {} : {availability: 'coming_soon', reason: `This Floci-OCI runtime does not run ${this.displayName}. Enable the service or upgrade to a build with ${this.displayName} support, such as floci-oci:nightly.`}
    }
}

import {RuntimeUnavailableError, httpStatusToCloudError} from './cloud-spi/errors'
import {cloudEndpoint} from './service/endpoints'
import {cloudHealthProbe, probeFlociHealth} from './service/flociHealth'

export interface GcpRuntimeFetchOptions {
    emptyOnNotFound?: boolean
    /** Resolve to a non-2xx response instead of throwing, for callers that read the status themselves. */
    errorResponses?: boolean
}

/**
 * Transport seam for the Floci-GCP runtime, mirroring `AzureRuntimeClient`.
 *
 * Both GCP adapters previously carried their own copy of this and threw away the
 * response body, so a failure surfaced as a bare "HTTP 500" with no explanation.
 */
export interface GcpRuntimeClient {
    readonly endpoint: string
    readonly project: string
    readonly location: string
    fetch(path: string, init?: RequestInit, options?: GcpRuntimeFetchOptions): Promise<Response | null>
    json<T>(path: string, init?: RequestInit, options?: GcpRuntimeFetchOptions): Promise<T | null>
    health(): Promise<void>
}

/** Google's REST error envelope. */
interface GcpErrorEnvelope {
    error?: {code?: number; message?: string; status?: string}
}

export class GcpRestRuntimeClient implements GcpRuntimeClient {
    constructor(
        readonly endpoint: string = gcpEndpoint(),
        readonly project: string = gcpProject(),
        readonly location: string = gcpLocation(),
    ) {}

    async fetch(path: string, init: RequestInit = {}, options: GcpRuntimeFetchOptions = {}): Promise<Response | null> {
        let res: Response
        try {
            res = await globalThis.fetch(`${this.endpoint}${path}`, init)
        } catch (error) {
            throw new RuntimeUnavailableError(
                `Cannot reach Floci-GCP at ${this.endpoint}: ${errorMessage(error)}`,
                {cause: error},
            )
        }

        if (options.emptyOnNotFound && res.status === 404) return null
        if (!res.ok && !options.errorResponses) {
            const detail = await readErrorDetail(res)
            throw httpStatusToCloudError(
                res.status,
                `GCP runtime request failed: HTTP ${res.status} ${path}${detail ? ` - ${detail}` : ''}`,
            )
        }

        return res
    }

    async json<T>(path: string, init: RequestInit = {}, options: GcpRuntimeFetchOptions = {}): Promise<T | null> {
        const res = await this.fetch(path, init, options)
        if (!res) return null
        return res.json() as Promise<T>
    }

    /**
     * Liveness probe on the control-plane `/_floci/health`, falling back to the
     * legacy `/_floci-gcp/health` of images older than floci-gcp 0.14.0.
     */
    async health(): Promise<void> {
        await probeFlociHealth(cloudHealthProbe('gcp', this.endpoint))
    }
}

export function gcpEndpoint(): string {
    return cloudEndpoint('gcp')
}

export function gcpProject(): string {
    return process.env.FLOCI_GCP_PROJECT ?? 'floci-local'
}

/** The billing account budgets live under, `XXXXXX-XXXXXX-XXXXXX`. The default is the account Floci-GCP lists. */
export function gcpBillingAccount(): string {
    return process.env.FLOCI_GCP_BILLING_ACCOUNT ?? '000000-000000-000000'
}

export function gcpLocation(): string {
    return process.env.FLOCI_GCP_LOCATION ?? 'us-central1'
}

export const gcp = new GcpRestRuntimeClient()

export async function checkGcpRuntime(endpoint: string = gcpEndpoint()): Promise<void> {
    await new GcpRestRuntimeClient(endpoint).health()
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/** Prefer Google's structured error message over the raw body. */
async function readErrorDetail(res: Response): Promise<string> {
    const text = await safeResponseText(res)
    if (!text) return ''
    try {
        const parsed = JSON.parse(text) as GcpErrorEnvelope
        return parsed.error?.message ?? text
    } catch {
        return text
    }
}

async function safeResponseText(res: Response): Promise<string> {
    try {
        return (await res.text()).trim().slice(0, 500)
    } catch {
        return ''
    }
}

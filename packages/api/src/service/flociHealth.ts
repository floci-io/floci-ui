import {RuntimeUnavailableError} from '../cloud-spi/errors'
import type {CloudProvider} from '../cloud-spi/types'

/** The control-plane health path every Floci emulator answers (floci-core ADR-0002). */
export const FLOCI_HEALTH_PATH = '/_floci/health'

/** A runtime's health path from before the `/_floci` contract, and the first release that has the contract. */
export interface LegacyHealth {
    path: string
    firstContractRelease: string
}

/**
 * The per-cloud health paths of images that predate the `/_floci` contract, used
 * only by the fallback to them. aws and azure are
 * absent: their older images already answer `/_floci/health`.
 *
 * Delete this, and the fallback, once no supported image predates the contract
 * (the emulators will retire these paths).
 */
export const LEGACY_HEALTH = {
    gcp: {path: '/_floci-gcp/health', firstContractRelease: 'floci-gcp 0.14.0'},
    oci: {path: '/_floci-oci/health', firstContractRelease: 'floci-oci 0.7.0'},
} as const satisfies Record<string, LegacyHealth>

export interface FlociHealthProbe {
    /** The emulator's base endpoint, named in error messages. */
    endpoint: string
    /** The health path on that endpoint. */
    path: string
    /** How the emulator is named in error messages, e.g. `Floci-AZ`. */
    label: string
    /** Count a 4xx as unavailable, for a runtime whose 404 means "this is not it". */
    rejectClientErrors: boolean
    /** The runtime's pre-contract health path, tried when `path` answers 404 or a foreign 503. */
    legacy?: LegacyHealth
}

const LABELS: Record<CloudProvider, string> = {
    aws: 'Floci core',
    azure: 'Floci-AZ',
    gcp: 'Floci-GCP',
    oci: 'Floci-OCI',
}

/**
 * The health probe of one cloud's runtime at `endpoint`: `/_floci/health` for
 * every cloud, with the legacy fallback for gcp and oci. A 4xx counts as
 * unavailable except on Floci core, whose older images answer it while up.
 */
export function cloudHealthProbe(cloud: CloudProvider, endpoint: string): FlociHealthProbe {
    return {
        endpoint,
        path: FLOCI_HEALTH_PATH,
        label: LABELS[cloud],
        rejectClientErrors: cloud !== 'aws',
        ...(cloud === 'gcp' || cloud === 'oci' ? {legacy: LEGACY_HEALTH[cloud]} : {}),
    }
}

/** What a probe that resolved learned beyond "the runtime answered". */
export interface FlociHealthResult {
    /** Set when the runtime only answered on its legacy health path: it should be upgraded. */
    hint: string | null
}

/**
 * Probe an emulator's health endpoint; resolve when the emulator answered.
 *
 * A 503 carrying a health report (`{"status": "DOWN", ...}`) is the emulator
 * saying one of its services has a problem, not that the emulator is absent: its
 * other services still work. Console Contract v2 counts that as reachable. A 5xx
 * without one, a refused connection, and (when asked) a 4xx are unavailable.
 *
 * With `legacy`, an image older than the `/_floci` contract is still found: a 404
 * on `path`, or a 503 without a health report (an older floci-gcp with Cloud
 * Storage disabled answers a Google error there), is retried once on the legacy
 * path. If that answers anything but 404, its answer decides, and the result
 * carries an upgrade hint. Any other answer on `path` gets no legacy request.
 */
export async function probeFlociHealth(probe: FlociHealthProbe): Promise<FlociHealthResult> {
    const {endpoint, path, label, legacy} = probe
    const res = await get(probe, path)
    // A 404 body is never read: an older floci-gcp answers it with a Cloud Storage error.
    const report = res.status === 503 ? await healthReport(res) : null

    if (legacy && (res.status === 404 || (res.status === 503 && report === null))) {
        const old = await get(probe, legacy.path)
        if (old.status !== 404) {
            judge(probe, old, old.status === 503 ? await healthReport(old) : null)
            return {
                hint: `${label} at ${endpoint} answers only the legacy ${legacy.path}: it is older than ` +
                    `${legacy.firstContractRelease}, the first release with ${FLOCI_HEALTH_PATH}. Upgrade the image.`,
            }
        }
        await old.body?.cancel()
    }

    judge(probe, res, report)
    return {hint: null}
}

async function get(probe: FlociHealthProbe, path: string): Promise<Response> {
    try {
        return await globalThis.fetch(`${probe.endpoint}${path}`, {method: 'GET'})
    } catch (error) {
        throw new RuntimeUnavailableError(
            `Cannot reach ${probe.label} at ${probe.endpoint}: ${errorMessage(error)}`,
            {cause: error},
        )
    }
}

/** Return when `res` shows the emulator answered, throw when it does not. */
function judge(probe: FlociHealthProbe, res: Response, report: string | null): void {
    if (res.ok) return
    if (res.status === 503 && report !== null) return
    if (res.status >= 500 || probe.rejectClientErrors) {
        throw new RuntimeUnavailableError(`${probe.label} at ${probe.endpoint} returned HTTP ${res.status}`)
    }
}

/** The health report's `status` (`UP` or `DOWN`), or null when the body is not a Floci health report. */
async function healthReport(res: Response): Promise<string | null> {
    try {
        const body: unknown = JSON.parse(await res.text())
        const status = typeof body === 'object' && body !== null ? (body as {status?: unknown}).status : undefined
        return status === 'UP' || status === 'DOWN' ? status : null
    } catch {
        return null
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

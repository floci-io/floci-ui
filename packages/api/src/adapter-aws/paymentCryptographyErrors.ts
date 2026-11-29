/**
 * Whether an error says the resource is not there.
 *
 * <p>Payment Cryptography answers a missing key with `ResourceNotFoundException` and
 * HTTP **400**, the way KMS does, so the name is the signal and the status is only
 * a fallback for the emulator.
 */
export function isNotFound(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    if ((error as {name?: string}).name === 'ResourceNotFoundException') return true
    const metadata = (error as {$metadata?: {httpStatusCode?: number}}).$metadata
    return metadata?.httpStatusCode === 404
}

/**
 * Whether an error says the runtime does not serve the operation at all.
 *
 * <p>A Floci build that predates an operation answers every call for it with
 * `UnknownOperationException`, which says the runtime has no such operation rather
 * than that the call failed. The console tells the two apart, because a runtime
 * without the operation is something the operator can act on and a failed call is
 * not.
 *
 * <p>The name is the signal and the status is only a fallback for the emulator, the
 * way {@link isNotFound} reads it.
 */
export function isNotImplemented(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const name = (error as {name?: string}).name
    if (name === 'UnknownOperationException' || name === 'NotImplemented' || name === 'UnsupportedOperationException') {
        return true
    }
    const metadata = (error as {$metadata?: {httpStatusCode?: number}}).$metadata
    return metadata?.httpStatusCode === 501
}

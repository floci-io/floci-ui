import {NOT_IMPLEMENTED_NAMES} from './awsErrors'

/**
 * Whether an error names the resource that is not there.
 *
 * <p>Payment Cryptography answers a missing key with `ResourceNotFoundException`
 * and HTTP **400**, the way KMS does, so the name is the signal.
 */
export function namesMissingResource(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    return (error as {name?: string}).name === 'ResourceNotFoundException'
}

/**
 * Whether an error says the resource is not there.
 *
 * <p>The name is the signal and the status is only a fallback for the emulator.
 *
 * <p>The name always wins over the status: a runtime that does not serve the
 * operation answers with the status a missing key carries, and a refusal that
 * names itself is not a missing resource whatever status it carries.
 */
export function isNotFound(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const name = (error as {name?: string}).name
    // The runtime that does not serve the operation says so by name, and what
    // is missing there is the operation, not the resource.
    if (name !== undefined && NOT_IMPLEMENTED_NAMES.has(name)) return false
    if (name === 'ResourceNotFoundException') return true
    // The status is a fallback for the emulator, and only where the name says
    // nothing: a refusal that names itself does not become a missing resource
    // because the status says 404.
    if (name !== undefined) return false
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
    if (name !== undefined) return NOT_IMPLEMENTED_NAMES.has(name)
    const metadata = (error as {$metadata?: {httpStatusCode?: number}}).$metadata
    return metadata?.httpStatusCode === 501
}

import {
    DeleteResourcePolicyCommand,
    GetKeyCommand,
    GetResourcePolicyCommand,
    PutResourcePolicyCommand,
    type PaymentCryptographyClient,
} from '@aws-sdk/client-payment-cryptography'
import {NotFoundError, ValidationError} from '../cloud-spi/errors'
import {isNotFound, isNotImplemented, namesMissingResource} from './paymentCryptographyErrors'

/** The prefix the ARN of a payment cryptography key carries. */
const KEY_ARN_PREFIX = 'arn:aws:payment-cryptography:'

/** The part of the ARN that names the resource, and the kind that carries it. */
const KEY_ARN_RESOURCE = ':key/'

/**
 * The ARN of a key, or the reason the value is not one.
 *
 * <p>The policy commands take the ARN of the key, so a value that is not one (an
 * alias name, a short key id) is refused here rather than by the service, which
 * answers with an InvalidArnException that says nothing the console can show.
 */
function requireKeyArn(keyArn: string): string {
    if (!isKeyArn(keyArn)) {
        throw new ValidationError(`the policy of a key is changed by the ARN of the key, not by ${keyArn}`)
    }
    return keyArn
}

/**
 * Whether the value is the ARN of a payment cryptography key.
 *
 * <p>The console names a key by its ARN, so the answer is usually yes, and the
 * ARN a caller names another way (an alias name, a short key id) is resolved to
 * the ARN the key has.
 *
 * <p>The ARN of an alias carries the same prefix as the ARN of a key, so the
 * resource part is what tells the two apart: the policy commands take the ARN of
 * a key alone.
 */
export function isKeyArn(value: string): boolean {
    return value.startsWith(KEY_ARN_PREFIX) && value.includes(KEY_ARN_RESOURCE)
}

/**
 * The policy of a key, and why it is not known.
 *
 * <p>A key that holds no policy is not the same as a key whose policy cannot be
 * read, and neither is the same as a key whose policy the runtime cannot answer
 * at all, so the three are told apart here rather than by the caller. A lookup
 * that failed carries no policy: the states cannot happen at once, so the type
 * says so and a policy that was read cannot be dropped by a caller that answers
 * more than one of them.
 */
export type KeyPolicyLookup =
    | {policy: string | null; unavailable?: false; unsupported?: false}
    | {policy: null; unavailable: true; unsupported?: false}
    | {policy: null; unavailable?: false; unsupported: true}

/**
 * The resource-based policy of a key, which is what lets another account use it.
 *
 * <p>The policy is enrichment: a key whose policy cannot be read is still a key,
 * so a denial or a throttle is reported rather than thrown, and the key stays on
 * screen. A key that holds no policy answers a policy of null, and so does a key
 * that is not there.
 *
 * <p>A runtime that does not serve the operation at all is said so, because it is
 * not a policy that could not be read: the runtime has no policies yet, and the
 * operator can tell that apart from a call that failed.
 */
export async function getKeyPolicy(
    client: PaymentCryptographyClient,
    keyArn: string,
): Promise<KeyPolicyLookup> {
    // The same rule the write path follows: the policy commands take the ARN of
    // a key. A value that is not one cannot be read, so it is reported as
    // unreadable rather than sent to the service, which would refuse it with an
    // error that says nothing the console can show.
    if (!isKeyArn(keyArn)) return {policy: null, unavailable: true}
    try {
        const res = await client.send(new GetResourcePolicyCommand({ResourceArn: keyArn}))
        return {policy: res.Policy ?? null}
    } catch (error) {
        // The runtime that does not serve the operation answers 404 with
        // UnknownOperationException, which a missing key also answers with, so
        // the runtime is asked first: it has no policy to read, while a missing
        // key has no policy to hold.
        if (isNotImplemented(error)) return {policy: null, unsupported: true}
        if (isNotFound(error)) return {policy: null}
        // The refusal says nothing of the policy the key holds, so it is reported
        // as unreadable rather than taken for one that is not there.
        return {policy: null, unavailable: true}
    }
}

/**
 * Whether the request says that the policy is to be taken away.
 *
 * <p>An empty policy and an explicit null are the two ways a request says the
 * policy is gone: the console's own removal sends an empty one, and a caller
 * that writes the removal as null means the same thing. The rule is kept here
 * because the adapter that acts on it and the feed that records what it did
 * have to answer the same question, and two answers to one question drift.
 */
export function isPolicyRemoval(policy: unknown): boolean {
    return policy === null || (typeof policy === 'string' && policy.trim() === '')
}

/**
 * Attaches a policy to a key, or replaces the one it holds.
 *
 * <p>The reference refuses a policy that grants public access, and says so.
 */
export async function putKeyPolicy(
    client: PaymentCryptographyClient,
    keyArn: string,
    policy: string,
): Promise<void> {
    // The service's ResourceArn takes a full key ARN, so a value that is not
    // one is refused here rather than by the service.
    const arn = requireKeyArn(keyArn)
    await client.send(new PutResourcePolicyCommand({ResourceArn: arn, Policy: policy}))
}

/**
 * Removes the policy of a key.
 *
 * <p>A key that holds no policy is a key whose policy is already gone, so the
 * removal has happened and the removal does not fail, the way the read path
 * takes a missing policy for none rather than for a policy it could not read.
 *
 * <p>The service answers a missing key with the same ResourceNotFoundException,
 * so the key is asked for when the removal is refused that way: a key that is
 * not there is reported as missing, not as a removal that happened.
 */
export async function deleteKeyPolicy(
    client: PaymentCryptographyClient,
    keyArn: string,
): Promise<void> {
    // The service's ResourceArn takes a full key ARN, so a value that is not
    // one is refused here rather than by the service.
    const arn = requireKeyArn(keyArn)
    try {
        await client.send(new DeleteResourcePolicyCommand({ResourceArn: arn}))
    } catch (error) {
        // A runtime that does not serve the operation has removed nothing, so
        // the removal must not pass for one that already happened.
        if (isNotImplemented(error)) throw error
        // A key that holds no policy is a key whose policy is already gone, and
        // the refusal that says so names the resource that is missing. A status
        // on its own says the request failed, not that the policy was gone.
        if (namesMissingResource(error)) {
            await requireKeyExists(client, arn)
            return
        }
        throw error
    }
}

/** Throws NotFoundError when the key the ARN names is not there. */
async function requireKeyExists(client: PaymentCryptographyClient, keyArn: string): Promise<void> {
    try {
        const res = await client.send(new GetKeyCommand({KeyIdentifier: keyArn}))
        if (res.Key) return
    } catch (error) {
        if (!isNotFound(error)) throw error
    }
    throw new NotFoundError(`the key ${keyArn} is not there`)
}

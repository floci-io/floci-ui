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

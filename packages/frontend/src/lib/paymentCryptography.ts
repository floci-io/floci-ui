import type {CloudResource} from "@/types/resource";

/**
 * The rule that a resource is a payment key, kept in one place.
 *
 * <p>The panel holds it and the call site that mounts the panel reads it, so the
 * two cannot drift apart and the panel cannot end up saying nothing where a
 * section was expected.
 */
export function isPaymentKey(resource: CloudResource | undefined): resource is CloudResource {
  return resource?.service === "paymentcryptography" && resource.type === "key";
}

/**
 * The state the API published for the policy of a key.
 *
 * <p>The API owns the state: it publishes the policy where it read one, it
 * publishes none where it read one and there is none, it says so where the read
 * failed, and it says so where the runtime does not serve the operation at all.
 * A state it published nothing about is not a state.
 */
export type PublishedPolicyState = "held" | "none" | "unreadable" | "unsupported" | "not-read";

/**
 * The policy the API published for a key, and the state it published it in.
 *
 * <p>The policy itself is only carried where the key holds one, so a state that
 * holds no policy does not claim one.
 */
export type PublishedPolicy =
  | {state: "held"; policy: string}
  | {state: "none"}
  | {state: "unreadable"}
  | {state: "unsupported"}
  | {state: "not-read"};

/**
 * The policy the API published for a key, kept in one place.
 *
 * <p>The API owns the state: it publishes the policy where it read one, it
 * publishes none where it read one and there is none, it publishes nothing at
 * all where it never read one, and it says so where the read failed or where
 * the runtime does not serve the operation. The names are read as own
 * properties, because a name inherited from the prototype is not a state the
 * API published.
 *
 * <p>The rule lives here so the draft the editor opens with and the sentence
 * the section picks cannot disagree about the policy the key holds.
 */
export function publishedPolicy(
  metadata: CloudResource["metadata"] | undefined,
): PublishedPolicy {
  if (!metadata) return {state: "not-read"};
  if (publishedFlag(metadata, "keyPolicyUnsupported")) return {state: "unsupported"};
  if (publishedFlag(metadata, "keyPolicyUnavailable")) return {state: "unreadable"};
  if (!publishedName(metadata, "keyPolicy")) return {state: "not-read"};
  const policy = metadata.keyPolicy;
  // A policy that is neither the document nor an explicit none is a state the
  // API did not publish, so it is not read as one.
  if (policy === null) return {state: "none"};
  return typeof policy === "string" ? {state: "held", policy} : {state: "not-read"};
}

/**
 * Whether the API published a name of its own, rather than one the prototype
 * carries.
 */
function publishedName(metadata: Record<string, unknown>, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(metadata, name);
}

/**
 * Whether the API published a flag of its own, and set it.
 */
function publishedFlag(metadata: Record<string, unknown>, name: string): boolean {
  return publishedName(metadata, name) && metadata[name] === true;
}

/**
 * The names a key was given.
 *
 * <p>A key has no name of its own, so an ARN is all the console could offer,
 * and an ARN is not something an operator remembers. An alias is the friendly
 * name for a key, and it is the name the operator knows it by.
 *
 * <p>The API publishes the names with the key, so the console reads them rather
 * than working out which alias names which key.
 */
export function aliasNamesOf(resource: CloudResource | undefined): string[] {
  const metadata = resource?.metadata;
  // A name inherited from the prototype is not a state the API published.
  if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, "aliasNames")) return [];
  const names = metadata.aliasNames;
  if (!Array.isArray(names)) return [];
  return names.filter((each): each is string => typeof each === "string" && each !== "");

}

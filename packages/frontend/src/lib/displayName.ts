import type {CloudResource} from "@/types/resource";

/**
 * The names a resource is known by.
 *
 * <p>An operator remembers a name and a tag, and nothing else. A key of a
 * payment operator has no name of its own, so the alias that names it is what
 * the operator knows it by, and an ARN is what they can neither remember nor
 * read aloud.
 *
 * <p>The API publishes the names beside the resource, so the console does not
 * work out which alias names which key for itself. The name is read as an own
 * property, because a name inherited from the prototype is not a state the API
 * published.
 */
export function namesOf(resource: CloudResource | undefined): string[] {
  const metadata = resource?.metadata;
  if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, "names")) return [];
  const names = metadata.names;
  // The member holds a list of names, so anything else is not a set of names
  // the API published.
  if (!Array.isArray(names)) return [];
  // A name that is only whitespace is not a name, and the same name twice is
  // one name, so the label is well formed whatever the API published. The name
  // is shown as it was normalised, so the value that was checked is the value
  // that is shown.
  const seen = new Set<string>();
  const normalised: string[] = [];
  for (const each of names) {
    if (typeof each !== "string") continue;
    const trimmed = each.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalised.push(trimmed);
  }
  return normalised;
}

/**
 * The identity of a resource, the thing it is named by when it has no names.
 */
export function identityOf(resource: CloudResource | undefined): string {
  return resource?.name || resource?.id || "";
}

/**
 * Whether the names of a resource could not be read.
 *
 * <p>The API publishes this beside the names it publishes: a key whose aliases
 * could not be read is not a key that has none, so the console says the names
 * are unknown rather than showing the resource under its identity alone.
 */
export function namesUnavailableOf(resource: CloudResource | undefined): boolean {
  const metadata = resource?.metadata;
  if (!metadata) return false;
  return Object.prototype.hasOwnProperty.call(metadata, "namesUnavailable") && metadata.namesUnavailable === true;
}

/**
 * The names of a resource, as one label.
 *
 * <p>The names are joined the same way everywhere they are shown, so a change
 * to the way they are joined cannot show a resource under two different
 * labels.
 */
export function namesLabel(names: string[]): string {
  return names.join(", ");
}

/**
 * The name a resource is known by.
 *
 * <p>A resource that was given names is named by them, and a resource that was
 * given none is named by its own name. A resource that was given names and has
 * an identity of its own is named by both, so a key that an alias names and
 * the alias itself are not shown under the same label.
 */
export function displayNameOf(resource: CloudResource | undefined): string {
  const names = namesOf(resource);
  const identity = identityOf(resource);
  if (names.length === 0) {
    // The names could not be read, so the resource is not a resource that has
    // none: the console says the name is unknown rather than showing the
    // identity as if it were the name.
    if (namesUnavailableOf(resource)) return `name unknown · ${identity}`;
    return identity;
  }
  const label = namesLabel(names);
  // The identity is beside the names only when it is not one of them, so an
  // identity that is already named is not named twice.
  if (identity === label || names.includes(identity)) return label;
  return identity ? `${label} · ${identity}` : label;
}

/**
 * The label of a choice that names a resource.
 *
 * <p>The name leads and the identity is beside it, and the columns of the
 * choice's own are between them, so the two choices of one key read alike and
 * the rule is written down in one place.
 */
export function optionLabelOf(resource: CloudResource | undefined, columns: string[] = []): string {
  const names = namesOf(resource);
  const identity = identityOf(resource);
  const between = [...columns, identity].filter((each) => each !== "");
  if (names.length === 0) {
    // The names could not be read, so the choice says the name is unknown
    // rather than showing the identity as if it were the name.
    if (namesUnavailableOf(resource)) return ["name unknown", ...between].join(" · ");
    return between.join(" · ");
  }
  const label = namesLabel(names);
  // The identity is beside the names only when it is not one of them, so an
  // identity that is already named is not named twice.
  if (names.includes(identity)) return [label, ...columns].join(" · ");
  const rest = between.join(" · ");
  if (rest === "" || rest === label) return label;
  return `${label} · ${rest}`;
}

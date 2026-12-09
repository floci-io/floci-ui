import type { CloudResource } from "@/types/resource";

/** Selected descendants are removed before their parent, across all hierarchy levels. */
export function deleteWaves(items: CloudResource[]): CloudResource[][] {
  const dependsOn = (child: CloudResource, parent: CloudResource) =>
    child.id !== parent.id && (
      child.metadata?.parentId === parent.id ||
      child.metadata?.vcnId === parent.id ||
      child.id.startsWith(`${parent.id}/`)
    );
  const waves: CloudResource[][] = [];
  let remaining = items;
  while (remaining.length > 0) {
    const leaves = remaining.filter(item =>
      remaining.some(parent => dependsOn(item, parent)) &&
      !remaining.some(child => dependsOn(child, item)),
    );
    if (leaves.length === 0) {
      waves.push(remaining);
      break;
    }
    waves.push(leaves);
    remaining = remaining.filter(item => !leaves.includes(item));
  }
  return waves;
}

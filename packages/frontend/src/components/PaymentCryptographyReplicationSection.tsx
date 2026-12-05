import {useEffect, useRef, useState} from "react";
import {useMutation, useQueryClient} from "@tanstack/react-query";
import {Globe2, Plus, Trash2} from "lucide-react";
import {setPaymentCryptographyKeyReplication} from "@/api/cloudProxyClient";
import {getAccountId} from "@/lib/accountStore";
import {getRegion} from "@/lib/regionStore";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";
import {capabilityEnabled} from "@/lib/capabilities";
import { cloudQueryKeys } from "@/api/queries/cloudQueries";

export interface PaymentCryptographyReplicationSectionProps {
  cloud: CloudProvider;
  /** The key that was read, when it was read. */
  resource?: CloudResource;
  /** The key itself could not be read, so nothing is known of its Regions. */
  keyUnreadable?: boolean;
  runtimeReachable: boolean;
  /** The schema's setKeyReplication capability; without it the changes are not offered. */
  replicationCapability?: CapabilitySchema<ResourceActionName>;
}

/**
 * The Regions a key is replicated to, and the key they belong to.
 *
 * <p>The Regions the key held when the draft began are kept next to the draft,
 * so a change is diffed against them and not against what the service holds
 * now: a Region that arrived while the panel was open is not one the draft ever
 * had, and a save that named the whole set would take it away.
 */
interface ReplicationChange {
  service: string;
  id: string;
  /** The Regions the key held when the draft began, or at the last reconcile. */
  base: string[];
  /** The Regions the panel shows. */
  regions: string[];
}

/**
 * The Regions a key is replicated to.
 *
 * <p>A replica is read-only, and the service answers for a replica with the kind
 * of the key and its primary Region alone: the Regions it is replicated to are
 * its primary's, and the service does not say them. The section points at the
 * primary rather than publish a set it does not have, and it offers no
 * controls, because a replica is read-only.
 *
 * <p>The Regions are the detail's to say, so the section speaks only of a key it
 * has read: a key that is not read yet and a key that could not be read are told
 * apart, and neither of them is shown as a key with no Regions.
 */
export function PaymentCryptographyReplicationSection({
  cloud,
  resource,
  keyUnreadable,
  runtimeReachable,
  replicationCapability,
}: PaymentCryptographyReplicationSectionProps) {
  const queryClient = useQueryClient();
  const writable = runtimeReachable && capabilityEnabled(replicationCapability);
  const reported = reportedRegions(resource);
  const kind = typeof resource?.metadata.multiRegionKeyType === "string"
    ? resource.metadata.multiRegionKeyType
    : null;
  const primary = typeof resource?.metadata.primaryRegion === "string"
    ? resource.metadata.primaryRegion
    : null;
  const isReplica = kind === "REPLICA";
  const [region, setRegion] = useState("");
  // The Regions the key held when the draft began, and the Regions the panel
  // shows. The draft begins with the first change and lives as long as the
  // panel does.
  const [draft, setDraft] = useState<{base: string[]; regions: string[]} | null>(null);

  const save = useMutation({
    mutationFn: (change: ReplicationChange) => {
      // The reference's own commands add Regions and remove Regions, and the
      // service holds the set the key has, so the request says which Region to
      // add and which to remove rather than a set the service has to diff.
      const add = change.regions.filter((each) => !change.base.includes(each));
      const remove = change.base.filter((each) => !change.regions.includes(each));
      return setPaymentCryptographyKeyReplication(cloud, change.service, change.id, {
        addReplicationRegions: add,
        removeReplicationRegions: remove,
      });
    },
    // Captured now: an account or region switch while the request is in flight
    // must not refresh another account's or region's resources. The queries
    // are scoped by both, so a key without the region names none of them.
    onMutate: () => ({accountId: getAccountId(), region: getRegion()}),
    onSuccess: (_result, change) => {
      // The key holds the draft's Regions now, so the next change is diffed
      // against them.
      setDraft((current) => (current ? {...current, base: change.regions} : current));
    },
    onError: (_error, change) => {
      // The change did not happen, so the panel shows the Regions the key holds:
      // a Region the service refused is not on screen, and the next change is
      // not sent it again.
      setDraft((current) => (current ? {base: change.base, regions: change.base} : current));
    },
    onSettled: (_result, _error, change, context) => {
      // The Region that was chosen is gone from the input, and the key is read
      // again, so the panel shows what the service now holds.
      setRegion("");
      if (!context) return;
      void queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorerResource(cloud, change.service, context.accountId, context.region, change.id),
      });
      void queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, change.service, context.accountId, context.region),
      });
    },
  });

  // The detail is the truth: when it arrives, the draft is reconciled with it,
  // so a Region another client added is not hidden by the draft. A change that
  // is in flight is not discarded.
  const pendingRef = useRef(false);
  useEffect(() => {
    pendingRef.current = save.isPending;
  }, [save.isPending]);
  useEffect(() => {
    if (pendingRef.current) return;
    const held = reportedRegions(resource);
    if (!held) return;
    setDraft((current) => (current ? {base: held, regions: held} : current));
  }, [resource]);

  // The key that was read is the one the section speaks of, so the flag that
  // says the key could not be read only counts while there is no key: a later
  // refetch that failed keeps the detail that was read.
  if (!resource) {
    return (
      <UnknownReplication
        reason={
          keyUnreadable
            ? "The key could not be read, so the Regions it is replicated to are unknown."
            : "The key has not been read yet, so the Regions it is replicated to are not known yet."
        }
      />
    );
  }

  const {service, id} = resource;
  // The Regions the panel shows: the draft's, or the detail's while there is
  // no draft.
  const regions = draft?.regions ?? reported ?? [];
  // The Regions the key held when the draft began: the removals are diffed
  // against these and not against what the service holds now. A reconcile
  // begins the draft again, so these are the Regions the key holds at the
  // last reconcile.
  const base = draft?.base ?? reported ?? [];
  // A Region is kept under the name the catalog knows it by, and that is its
  // lower-case name, so the Region that was typed is folded before it is
  // compared with the Regions the key holds and before it is sent.
  const chosen = region.trim().toLowerCase();

  // A replica is answered with the kind of the key and its primary Region
  // alone: the Regions it is replicated to are its primary's, and the service
  // does not say them. The panel points at the primary rather than publish a
  // set it does not have, and it offers no control, because a replica is
  // read-only.
  if (isReplica) {
    return (
      <section className="inspector-section">
        <p className="metric-label">Replication</p>
        <p className="muted compact-text">
          This key is a replica of the key in {primary ?? "another Region"}, and a replica is
          read-only.
        </p>
        <p className="muted compact-text">
          The Regions it is replicated to are the ones the key in {primary ?? "another Region"}{" "}
          holds.
        </p>
      </section>
    );
  }
  if (!reported) {
    return (
      <UnknownReplication reason="The service did not say which Regions the key is replicated to." />
    );
  }

  /** A change of the Regions, which is saved as it is made. */
  const change = (next: string[]) => {
    setDraft({base, regions: next});
    save.mutate({service, id, base, regions: next});
  };

  return (
    <section className="inspector-section">
      <p className="metric-label">Replication</p>
      <p className="muted compact-text">
        The Regions the key is replicated to. A key must be exportable to be replicated.
      </p>
      {regions.length === 0 ? (
        <p className="muted compact-text">The key is replicated to no other Region.</p>
      ) : (
        <div className="metadata-tags">
          {regions.map((each) => (
            <span className="metadata-tag" key={each}>
              <Globe2 size={12} />
              <span>{each}</span>
              <button
                className="icon-btn"
                type="button"
                aria-label={`Stop replicating to ${each}`}
                disabled={!writable || save.isPending}
                onClick={() => change(regions.filter((other) => other !== each))}
              >
                <Trash2 size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="input-row plain">
        <input
          className="input"
          aria-label="Region to replicate to"
          placeholder="us-east-2"
          value={region}
          // The input is cleared when the save settles, so it is closed
          // while the request is in flight: a Region typed now would be
          // wiped without a word.
          disabled={save.isPending}
          onChange={(event) => setRegion(event.target.value)}
        />
        <button
          className="button small"
          type="button"
          // A Region the key is already replicated to is not a change: the
          // diff against the Regions the key holds would be empty, and the
          // request would add and remove nothing, so the input would be
          // cleared and the queries refreshed for a write that never
          // happened.
          disabled={
            !writable ||
            save.isPending ||
            chosen === "" ||
            regions.includes(chosen)
          }
          onClick={() => change([...regions, chosen])}
        >
          <Plus size={12} />
          Replicate to
        </button>
      </div>
      {save.error instanceof Error && (
        <p className="form-error" role="alert">
          {save.error.message}
        </p>
      )}
    </section>
  );
}

/** The section's frame, with the reason the Regions of the key are not known. */
function UnknownReplication({reason}: {reason: string}) {
  return (
    <section className="inspector-section">
      <p className="metric-label">Replication</p>
      <p className="muted compact-text">{reason}</p>
    </section>
  );
}

/**
 * The Regions the key holds, as the detail answers them.
 *
 * <p>The API publishes the Regions with every key, the rows of the table
 * included, so a row carries them too. A replica is the one key the service
 * answers with its primary Region alone, so it carries none, and the section
 * tells a replica apart by the kind of the key rather than by the member being
 * missing.
 */
function reportedRegions(resource: CloudResource | undefined): string[] | undefined {
  const regions = resource?.metadata.replicationRegions;
  if (!Array.isArray(regions)) return undefined;
  return regions.filter((each): each is string => typeof each === "string");
}

import {useEffect, useState} from "react";
import {useMutation, useQueryClient} from "@tanstack/react-query";
import {ShieldCheck, Trash2} from "lucide-react";
import {setPaymentCryptographyKeyPolicy} from "@/api/cloudProxyClient";
import {getAccountId} from "@/lib/accountStore";
import {getRegion} from "@/lib/regionStore";
import {publishedPolicy, type PublishedPolicyState} from "@/lib/paymentCryptography";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";
import {capabilityEnabled} from "@/lib/capabilities";
import { cloudQueryKeys } from "@/api/queries/cloudQueries";

interface PaymentCryptographyPolicySectionProps {
  cloud: CloudProvider;
  /** The key that was read, when it was read. */
  resource?: CloudResource;
  /** The key itself could not be read, so nothing is known of its policy. */
  keyUnreadable?: boolean;
  runtimeReachable: boolean;
  /** The schema's setKeyPolicy capability; without it the changes are not offered. */
  policyCapability?: CapabilitySchema<ResourceActionName>;
}

/**
 * The state the API published for the policy of a key.
 *
 * <p>The API owns the state: it publishes the policy where it read one, it
 * publishes none where it did not read one, and it says so when the read
 * failed or when the runtime does not serve the operation at all. The console
 * only picks the sentence.
 */
type PolicyState = PublishedPolicyState | "key-unreadable";

/** What the console says for each state the API published. */
const POLICY_SENTENCES: Record<PolicyState, string> = {
  held: "The policy that lets another account use this key.",
  none: "No policy: the key is used only by the account that holds it.",
  unreadable: "The policy could not be read.",
  unsupported: "The runtime does not support policies yet.",
  "not-read": "The policy has not been read yet.",
  "key-unreadable": "The key could not be read, so its policy is unknown.",
};

/**
 * The resource-based policy of a key.
 *
 * <p>A policy is what lets another account use the key, and the reference refuses
 * one that grants public access.
 *
 * <p>The section speaks about the key it was given, which is the key the console
 * read: a table's row carries no policy, so a section handed one would claim
 * something of a key it has not read.
 */
export function PaymentCryptographyPolicySection({
  cloud,
  resource,
  keyUnreadable,
  runtimeReachable,
  policyCapability,
}: PaymentCryptographyPolicySectionProps) {
  const queryClient = useQueryClient();
  const writable = runtimeReachable && capabilityEnabled(policyCapability);
  // The policy the key holds is read through the rule the console keeps in
  // one place, so the draft the editor opens with and the sentence the
  // section picks cannot disagree about it.
  const published = publishedPolicy(resource?.metadata);
  const held = published.state === "held" ? published.policy : "";
  const state = policyState(resource, keyUnreadable);
  const [policy, setPolicy] = useState(held);
  const [editing, setEditing] = useState(false);
  // The failure of the write the operator made last. React Query keeps a
  // mutation's error until that mutation runs again, so the failure of a save
  // would still be on screen after a removal that worked.
  const [failure, setFailure] = useState<string | null>(null);

  // The key's policy is the truth, but a draft the user is writing is theirs:
  // a refresh that arrives while the editor is open does not take it.
  useEffect(() => {
    if (editing) return;
    setPolicy(held);
    setEditing(false);
  }, [held, resource?.id, editing]);

  const save = useMutation({
    mutationFn: (variables: {policy: string; target: CloudResource}) =>
      setPaymentCryptographyKeyPolicy(cloud, variables.target.service, variables.target.id, {
        policy: variables.policy,
      }),
    // Captured when the request is made: an account or region switch while it
    // is in flight must not refresh another account's or region's resources.
    onMutate: () => {
      setFailure(null);
      return {accountId: getAccountId(), region: getRegion()};
    },
    onError: (error) => setFailure(error instanceof Error ? error.message : String(error)),
    onSuccess: async (_result, variables, context) => {
      // The write stays pending until the key has been read back, so the panel
      // does not offer to write again over a policy it has not read, and a
      // draft the user starts in that window is not lost when the read lands.
      await queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorerResource(cloud, variables.target.service, context.accountId, context.region, variables.target.id),
      });
      await queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, variables.target.service, context.accountId, context.region),
      });
      setEditing(false);
    },
  });

  const remove = useMutation({
    mutationFn: (target: CloudResource) =>
      setPaymentCryptographyKeyPolicy(cloud, target.service, target.id, { policy: "" }),
    // Captured when the request is made, for the same reason as the save.
    onMutate: () => {
      setFailure(null);
      return {accountId: getAccountId(), region: getRegion()};
    },
    onError: (error) => setFailure(error instanceof Error ? error.message : String(error)),
    onSuccess: async (_result, target, context) => {
      // The removal waits for the read-back for the same reason the save does:
      // a write that is offered again over a policy that has not been read
      // back would leave the key holding whichever write landed last.
      await queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorerResource(cloud, target.service, context.accountId, context.region, target.id),
      });
      await queryClient.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, target.service, context.accountId, context.region),
      });
      setEditing(false);
    },
  });

  // A write that is in flight holds the controls still: a second write would
  // land after it and win, and the policy the key holds would be whichever
  // landed last.
  const writing = save.isPending || remove.isPending;

  return (
    <section className="inspector-section">
      <p className="metric-label">Key policy</p>
      {editing ? (
        <>
          <textarea
            className="textarea code-textarea"
            rows={8}
            value={policy}
            aria-label="Key policy"
            // The editor closes when the save succeeds, so an edit made during
            // the request would be lost without a word.
            disabled={save.isPending}
            onChange={(event) => setPolicy(event.target.value)}
          />
          <button
            className="button small primary"
            type="button"
            disabled={!writable || writing || policy.trim() === ""}
            onClick={() => {
              if (!resource) return;
              save.mutate({policy, target: resource});
            }}
          >
            Save policy
          </button>{" "}
          <button
            className="button small"
            type="button"
            // The editor closes when the save succeeds, so a cancel during the
            // request would throw away the draft that was sent.
            disabled={save.isPending}
            onClick={() => {
              // The draft is gone: the policy the key holds is what the editor
              // shows the next time it is opened.
              setPolicy(held);
              setEditing(false);
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <p className="muted compact-text">{POLICY_SENTENCES[state]}</p>
          {(state === "held" || state === "none") && (
            <button
              className="button small"
              type="button"
              disabled={!writable || writing}
              onClick={() => setEditing(true)}
            >
              <ShieldCheck size={12} />
              {state === "held" ? "Edit policy" : "Attach a policy"}
            </button>
          )}{" "}
          {state === "held" && (
            <button
              className="button small"
              type="button"
              disabled={!writable || writing}
              onClick={() => {
                if (!resource) return;
                remove.mutate(resource);
              }}
            >
              <Trash2 size={12} />
              Remove policy
            </button>
          )}
        </>
      )}
      {failure !== null && (
        <p className="form-error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}

/**
 * The state the key's metadata publishes for its policy.
 *
 * <p>The state is read through the rule the console keeps in one place, so the
 * names are read as own properties there: a name inherited from the prototype
 * is not a state the API published.
 *
 * <p>A key that was not read at all is not a key whose policy is none. A key
 * that was read is a key that was read, whatever else the caller says about it,
 * so the key the console read is the one the state is taken from.
 */
function policyState(
  resource: CloudResource | undefined,
  keyUnreadable?: boolean,
): PolicyState {
  if (!resource) return keyUnreadable ? "key-unreadable" : "not-read";
  return publishedPolicy(resource.metadata).state;
}

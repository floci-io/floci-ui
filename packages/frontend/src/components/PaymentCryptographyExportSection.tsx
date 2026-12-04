import {useEffect, useMemo, useRef, useState} from "react";
import {useMutation} from "@tanstack/react-query";
import {Check, Copy, Download} from "lucide-react";
import {exportPaymentCryptographyKey} from "@/api/cloudProxyClient";
import {optionLabelOf} from "@/lib/displayName";
import {pairingsPublished, wrappingKeysFor} from "@/lib/paymentCryptographyWrapping";
import {COPY_REFUSED_MESSAGE, useCopyToClipboard} from "@/lib/useCopyToClipboard";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";
import type {ServiceSchema} from "@/types/schema";

export interface PaymentCryptographyExportSectionProps {
  cloud: CloudProvider;
  /** The key that was read, when it was read. */
  resource?: CloudResource;
  /**
   * The rows of the service's own list, which name the keys a wrapping key may
   * be chosen from.
   *
   * <p>They are not the rows the table shows: those are the ones the search box
   * and the facet narrowed, and a wrapping key is a key of the account whether
   * the table is showing it or not.
   */
  accountResources?: CloudResource[];
  /** The list of the account's keys is still being read. */
  accountResourcesLoading?: boolean;
  /** The list of the account's keys could not be read. */
  accountResourcesError?: boolean;
  /** The service's schema, which publishes the pairings the service allows. */
  schema?: ServiceSchema;
  runtimeReachable: boolean;
  /** The key itself could not be read, so nothing is known of its material. */
  keyUnreadable?: boolean;
}

/**
 * The material a key leaves under.
 *
 * <p>The form the console offers is the TR-31 block the service wraps with a key
 * the account holds. The wrapping key has to be one the service allows: a key
 * encryption key that may wrap, and at least as strong as the key it carries, which
 * is the reference's own matrix.
 */
export function PaymentCryptographyExportSection({
  cloud,
  resource,
  accountResources,
  accountResourcesLoading,
  accountResourcesError,
  schema,
  runtimeReachable,
  keyUnreadable,
}: PaymentCryptographyExportSectionProps) {
  const [wrappingKey, setWrappingKey] = useState("");
  const {copied, copyFailed, copy, reset: resetCopy} = useCopyToClipboard();
  const activeRequest = useRef<AbortController | null>(null);
  const resourceId = resource?.id;

  // The material of a key the reader has left is not wanted any more, so the
  // request for it is cancelled when the section goes away or the key changes.
  // The choice of the wrapping key goes with it: it was a choice for the key
  // that is left behind, and the key that is on screen may not be carried by
  // it.
  useEffect(() => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setWrappingKey("");
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [resourceId]);

  const allowed = useMemo(
    () => (resource ? wrappingKeysFor(resource, accountResources, schema) : []),
    [resource, accountResources, schema],
  );

  const exportMut = useMutation({
    // The material is the most secret thing this console holds, so it does not
    // stay in the mutation cache once the section that shows it is gone.
    gcTime: 0,
    // The key that leaves and the key it leaves under are both named by the
    // request, so the request carries the wrapping key that is on screen and
    // not the one the last render closed over.
    mutationFn: async (target: {resource: CloudResource; wrappingKeyArn: string}) => {
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      try {
        return await exportPaymentCryptographyKey(
          cloud,
          target.resource.service,
          target.resource.id,
          {wrappingKeyArn: target.wrappingKeyArn},
          controller.signal,
        );
      } catch (error) {
        // The reader went away, so the refusal is not about them.
        if (controller.signal.aborted) return null;
        throw error;
      }
    },
  });

  // The material belongs to the key it was read from, so it is shown only
  // while that key is the one on the screen.
  const material =
    exportMut.variables?.resource.id === resourceId ? (exportMut.data?.keyMaterial ?? "") : "";

  // The material leaves the mutation state with the key it was read for: it is
  // the most secret thing this console holds, so it does not stay in the state
  // of a key that is no longer on the screen. The reset is held in a ref, so
  // the effect that calls it is not run again by the mutation's own identity.
  const resetMaterial = useRef<() => void>(() => {});
  resetMaterial.current = exportMut.reset;
  useEffect(() => {
    resetMaterial.current();
  }, [resourceId]);

  if (!resource) {
    // The key was not read, so nothing is known of the material it leaves
    // under: the console says that rather than speaking about a key it has
    // not read. A key that was read is spoken of, whatever else was said.
    if (!keyUnreadable) return null;
    return (
      <section className="inspector-section">
        <p className="metric-label">Export</p>
        <p className="muted compact-text">
          The key could not be read, so its material is unknown.
        </p>
      </section>
    );
  }

  // The API publishes whether the key may leave. A key it said nothing about is
  // neither able to leave nor unable to, so the console does not work the state
  // out for itself.
  const exportable =
    typeof resource.metadata.exportable === "boolean" ? resource.metadata.exportable : null;
  // Whether the key is enabled is the service's to say as well: a key that is
  // disabled does no work, and one whose state was not read is not a key that
  // may leave.
  const enabled = typeof resource.metadata.enabled === "boolean" ? resource.metadata.enabled : null;

  return (
    <section className="inspector-section" aria-busy={exportMut.isPending}>
      <p className="metric-label">Export</p>
      <p className="muted compact-text">
        The key leaves under a TR-31 block the service wraps with a key of this account.
      </p>
      <div className="input-row plain">
        <select
          className="input"
          aria-label="Wrapping key"
          disabled={exportMut.isPending}
          value={wrappingKey}
          onChange={(event) => {
            setWrappingKey(event.target.value);
            // The material of the last export is not the material of this one, so
            // it goes rather than being left on the screen under another key.
            exportMut.reset();
            // The copy state belongs to the material under the button, so it
            // goes with it.
            resetCopy();
          }}
        >
          <option value="">Choose a wrapping key</option>
          {allowed.map((row) => (
            <option key={row.id} value={row.id}>
              {/* The name the operator knows the key by leads, because an ARN
                  is not something an operator remembers. */}
              {optionLabelOf(row, [
                row.metadata.keyUsage ? String(row.metadata.keyUsage) : "",
                row.metadata.keyAlgorithm ? String(row.metadata.keyAlgorithm) : "",
              ])}
            </option>
          ))}
        </select>
        <button
          className="button small"
          type="button"
          disabled={
            !runtimeReachable ||
            exportMut.isPending ||
            // The chosen key has to be one of the keys the service still
            // offers, or the request asks it to wrap under a key it refuses.
            !allowed.some((row) => row.id === wrappingKey) ||
            exportable !== true ||
            // A key that is disabled does no work, and the service refuses to
            // export it, so the export is not offered for one.
            enabled !== true
          }
          onClick={() => {
            // A copy that was made of another material is not a copy of this
            // one, so the state goes before the new material arrives.
            resetCopy();
            // The request names the wrapping key by the ARN the service takes,
            // so the id the console knows it by is resolved to it here. A key
            // that has no ARN is not offered, so there is always one.
            const chosen = allowed.find((row) => row.id === wrappingKey);
            if (!chosen) return;
            exportMut.mutate({resource, wrappingKeyArn: String(chosen.metadata.arn)});
          }}
        >
          <Download size={12} />
          {exportMut.isPending ? "Exporting..." : "Export key"}
        </button>
      </div>
      {exportable === false && (
        <p className="muted compact-text">
          This key is not exportable, so its material does not leave. A key that
          has to be shared is made exportable when it is made.
        </p>
      )}
      {exportable === null && (
        <p className="muted compact-text">
          The service did not say whether the key may leave, so the export is not
          offered.
        </p>
      )}
      {enabled === false && (
        <p className="muted compact-text">
          This key is not enabled, so its material does not leave. A key that is
          disabled does no work.
        </p>
      )}
      {enabled === null && (
        <p className="muted compact-text">
          The service did not say whether the key is enabled, so the export is
          not offered.
        </p>
      )}
      {allowed.length === 0 && (
        <p className="muted compact-text">
          {candidatesSentence(
            resource,
            accountResources,
            accountResourcesLoading,
            accountResourcesError,
            schema,
          )}
        </p>
      )}
      {material && (
        <>
          <textarea
            className="textarea code-textarea"
            readOnly
            rows={6}
            value={material}
            aria-label="Exported key material"
          />
          {exportMut.data?.format && (
            <p className="muted compact-text">Form: {exportMut.data.format}</p>
          )}
          {exportMut.data?.keyCheckValue && (
            <p className="muted compact-text">Check value: {exportMut.data.keyCheckValue}</p>
          )}
          <button className="button small" type="button" onClick={() => void copy(material)}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            Copy material
          </button>
          <p className="muted compact-text">
            The material stays in the clipboard until the clipboard is written to
            again, and it is the most secret thing this console holds.
          </p>
          <span className="muted compact-text" role="status">
            {copied ? "Copied" : ""}
          </span>
          {copyFailed && (
            <p className="form-error" role="alert">
              {COPY_REFUSED_MESSAGE}
            </p>
          )}
        </>
      )}
      {exportMut.error instanceof Error && exportMut.variables?.resource.id === resourceId && (
        <p className="form-error" role="alert">
          {exportMut.error.message}
        </p>
      )}
    </section>
  );
}

/**
 * What the console says about the keys that may carry this one.
 *
 * <p>The list of the account's keys is not read yet, is being read, and could not
 * be read are three different states, and only the last of them is a statement
 * about the account. The console says which one it is in rather than claiming
 * that the account holds no key that may carry this one.
 */
function candidatesSentence(
  carried: CloudResource,
  accountResources: CloudResource[] | undefined,
  loading: boolean | undefined,
  failed: boolean | undefined,
  schema: ServiceSchema | undefined,
): string {
  if (failed) {
    return "The keys of this account could not be read, so it is not known which of them may carry this one.";
  }
  if (!pairingsPublished(schema)) {
    return "The service has not published which keys may carry this one, so the console cannot offer one.";
  }
  if (loading || accountResources === undefined) {
    return "The keys of this account have not been read yet, so it is not known which of them may carry this one.";
  }
  // The key on the screen is read apart from the account's list, so the
  // algorithm it is made of can be unknown while the list is known. The
  // console does not say the account holds no usable key when it does not
  // know what the key is made of.
  if (!carried.metadata?.keyAlgorithm) {
    return "The service did not say what algorithm this key is made of, so it is not known which keys may carry it.";
  }
  return "No key of this account may carry this one: a wrapping key has to be a key encryption key that may wrap, and at least as strong as the key it carries.";
}

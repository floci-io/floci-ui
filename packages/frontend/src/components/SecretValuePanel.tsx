import {useEffect, useRef, useState} from "react";
import {Check, Copy, Eye, EyeOff, KeyRound, Loader2, Plus, Save, Trash2} from "lucide-react";
import {revealSecretValue, setSecretValue, type SecretValue} from "@/api/cloudProxyClient";
import {
  parseKeyValueEntries,
  serializeKeyValueEntries,
  type SecretKeyValueEntry,
} from "@/lib/secretValue";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";

interface SecretValuePanelProps {
  cloud: CloudProvider;
  resource?: CloudResource;
  runtimeReachable: boolean;
  /** The service advertises setValue, so the value can be replaced. */
  canSet: boolean;
  /** Called after a new value is stored, so the inspected secret can be read again. */
  onChanged: () => void;
}

type Mode = "key-value" | "raw";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The runtime refused the request.";
}

/**
 * The value of the selected secret, shown only after the user asks for it.
 *
 * The value lives in this component's state alone, never in the query cache, so
 * hiding it, selecting another secret or leaving the page drops the plaintext.
 */
export function SecretValuePanel({cloud, resource, runtimeReachable, canSet, onChanged}: SecretValuePanelProps) {
  const [value, setValue] = useState<SecretValue | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<Mode>("raw");
  const [editing, setEditing] = useState(false);
  const [editorMode, setEditorMode] = useState<Mode>("raw");
  const [draftValue, setDraftValue] = useState("");
  const [entries, setEntries] = useState<SecretKeyValueEntry[]>([]);
  const [editorError, setEditorError] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const request = useRef<AbortController | null>(null);
  // Bumped whenever the value is dropped, so a save that lands afterwards cannot bring it back.
  const epoch = useRef(0);
  // The ARN when there is one: it cannot collide with a secret recreated under the same
  // name, and it never travels as a bare "." or ".." path segment.
  const arn = resource?.metadata?.arn;
  const secretId = typeof arn === "string" && arn ? arn : resource?.id;

  function forget() {
    epoch.current += 1;
    request.current?.abort();
    request.current = null;
    setValue(null);
    setLoading(false);
    setLoadError(null);
    setViewMode("raw");
    setEditing(false);
    setEditorMode("raw");
    setDraftValue("");
    setEntries([]);
    setEditorError("");
    setSaving(false);
    setCopied(false);
  }

  // A new secret starts hidden, and leaving drops the value and any request in flight.
  useEffect(() => () => request.current?.abort(), [cloud, secretId]);

  if (!resource || !secretId) return null;

  const deleted = resource.status === "deleted";
  const isBinary = Boolean(value && value.secretString === undefined && value.secretBinaryBase64 !== undefined);
  const valueEntries = value?.secretString === undefined ? null : parseKeyValueEntries(value.secretString);
  const shownText = value?.secretString ?? value?.secretBinaryBase64;

  async function reveal() {
    if (!secretId || loading) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await revealSecretValue(cloud, secretId, controller.signal);
      if (controller.signal.aborted) return;
      setValue(next);
      setViewMode(next.secretString !== undefined && parseKeyValueEntries(next.secretString) ? "key-value" : "raw");
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(errorMessage(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  function startEditing() {
    if (isBinary) return;
    const secretString = value?.secretString ?? "";
    const parsed = parseKeyValueEntries(secretString);
    setDraftValue(secretString);
    setEntries(parsed ?? []);
    setEditorMode(viewMode === "key-value" && parsed ? "key-value" : "raw");
    setEditorError("");
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setDraftValue("");
    setEntries([]);
    setEditorMode("raw");
    setEditorError("");
  }

  function switchEditorMode(mode: Mode) {
    if (mode === editorMode) return;
    if (mode === "key-value") {
      const parsed = parseKeyValueEntries(draftValue);
      if (!parsed) {
        setEditorError("Key-value editing is available only for a JSON object.");
        return;
      }
      setEntries(parsed);
      setEditorError("");
      setEditorMode("key-value");
      return;
    }
    const serialized = serializeKeyValueEntries(entries);
    if ("error" in serialized) {
      setEditorError(serialized.error);
      return;
    }
    setDraftValue(serialized.secretString);
    setEditorError("");
    setEditorMode("raw");
  }

  function updateEntry(id: string, field: "key" | "value", next: string) {
    setEntries((current) => current.map((entry) => (entry.id === id ? {...entry, [field]: next} : entry)));
    setEditorError("");
  }

  async function save() {
    if (!secretId || saving) return;
    let secretString = draftValue;
    if (editorMode === "key-value") {
      const serialized = serializeKeyValueEntries(entries);
      if ("error" in serialized) {
        setEditorError(serialized.error);
        return;
      }
      secretString = serialized.secretString;
    }
    if (!secretString) {
      setEditorError("Secret value is required.");
      return;
    }
    setSaving(true);
    const started = epoch.current;
    try {
      const stored = await setSecretValue(cloud, secretId, secretString);
      if (epoch.current !== started) {
        onChanged();
        return;
      }
      setValue({versionId: stored.versionId, secretString, createdAt: null});
      setLoadError(null);
      setViewMode(parseKeyValueEntries(secretString) ? "key-value" : "raw");
      cancelEditing();
      onChanged();
    } catch (error) {
      if (epoch.current === started) setEditorError(`Could not save the new value: ${errorMessage(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function copyValue() {
    if (shownText === undefined) return;
    try {
      await navigator.clipboard.writeText(shownText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be denied; there is nothing to recover.
    }
  }

  return (
    <section className="table-panel">
      <div className="dynamic-stage-header">
        <div>
          <p className="eyebrow">Secret value</p>
          <h2><KeyRound size={15} /> Value</h2>
          <p className="muted compact-text">
            The value is read from the runtime only when you reveal it, and is dropped again when you hide it or select another secret.
          </p>
        </div>
      </div>

      <div style={{display: "flex", flexDirection: "column", gap: 12, padding: "0 16px 16px"}}>
        {deleted ? (
          <p className="muted compact-text">A deleted secret has no value to show.</p>
        ) : !value && !editing ? (
          <>
            <button
              type="button"
              className="button"
              onClick={() => void reveal()}
              disabled={!runtimeReachable || loading}
              style={{alignSelf: "flex-start"}}
            >
              {loading ? <Loader2 size={13} className="spin" /> : <Eye size={13} />}
              Reveal secret value
            </button>
            {loadError && <p role="alert" style={{color: "var(--status-error)", fontSize: 13, margin: 0}}>Could not load the value: {loadError}</p>}
            {loadError && canSet && (
              // A secret created without a value has no version to reveal; storing one is the way forward.
              <button type="button" className="button" onClick={startEditing} disabled={!runtimeReachable} style={{alignSelf: "flex-start"}}>
                <Save size={13} />
                Set a value
              </button>
            )}
          </>
        ) : editing ? (
          <>
            <div style={{display: "flex", alignItems: "center", gap: 8}}>
              <p style={{fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", margin: 0}}>
                New secret value
              </p>
              <div className="drawer-tabs" style={{marginLeft: "auto"}}>
                <button type="button" className={`drawer-tab ${editorMode === "key-value" ? "active" : ""}`} onClick={() => switchEditorMode("key-value")}>
                  Key-value
                </button>
                <button type="button" className={`drawer-tab ${editorMode === "raw" ? "active" : ""}`} onClick={() => switchEditorMode("raw")}>
                  Plain text
                </button>
              </div>
            </div>
            {editorMode === "key-value" ? (
              <div style={{border: "1px solid var(--border)", borderRadius: 4, overflow: "hidden"}}>
                <div style={{display: "grid", gridTemplateColumns: "1fr 1fr 32px", gap: 6, padding: "7px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-3)", fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em"}}>
                  <span>Key</span>
                  <span>Value</span>
                  <span />
                </div>
                {entries.map((entry) => (
                  <div key={entry.id} style={{display: "grid", gridTemplateColumns: "1fr 1fr 32px", gap: 6, padding: 8, borderBottom: "1px solid var(--border)"}}>
                    <input className="input" aria-label="Secret key" value={entry.key} onChange={(e) => updateEntry(entry.id, "key", e.target.value)} placeholder="Key" />
                    <input className="input" aria-label={`Value for ${entry.key || "new key"}`} value={entry.value} onChange={(e) => updateEntry(entry.id, "value", e.target.value)} placeholder="Value" />
                    <button
                      type="button"
                      className="icon-btn"
                      title="Delete entry"
                      aria-label={`Delete ${entry.key || "entry"}`}
                      onClick={() => setEntries((current) => current.filter((each) => each.id !== entry.id))}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <div style={{padding: 8}}>
                  <button
                    type="button"
                    className="button"
                    onClick={() => setEntries((current) => [...current, {id: crypto.randomUUID(), key: "", value: "", kind: "string"}])}
                  >
                    <Plus size={13} />
                    Add key-value pair
                  </button>
                </div>
              </div>
            ) : (
              <textarea
                aria-label="Secret value"
                className="json-editor"
                style={{minHeight: 180}}
                value={draftValue}
                onChange={(e) => { setDraftValue(e.target.value); setEditorError(""); }}
                spellCheck={false}
              />
            )}
            {editorError && <span role="alert" style={{fontSize: 12, color: "var(--status-error)"}}>{editorError}</span>}
            <div style={{display: "flex", gap: 8}}>
              <button type="button" className="button primary" disabled={saving || !runtimeReachable} onClick={() => void save()}>
                {saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                Save new version
              </button>
              <button type="button" className="button" onClick={cancelEditing} disabled={saving}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            <div style={{display: "flex", alignItems: "center", gap: 8}}>
              <span style={{fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em"}}>
                {isBinary ? "Binary value (base64)" : "Secret value"}
              </span>
              <button type="button" className="icon-btn" style={{marginLeft: "auto"}} title="Hide" aria-label="Hide secret value" onClick={forget}>
                <EyeOff size={13} />
              </button>
              <button type="button" className="icon-btn" title="Copy" aria-label="Copy secret value" onClick={() => void copyValue()}>
                {copied ? <Check size={13} color="var(--status-ok)" /> : <Copy size={13} />}
              </button>
            </div>
            {!isBinary && valueEntries && (
              <div className="drawer-tabs" style={{alignSelf: "flex-start"}}>
                <button type="button" className={`drawer-tab ${viewMode === "key-value" ? "active" : ""}`} onClick={() => setViewMode("key-value")}>
                  Key-value
                </button>
                <button type="button" className={`drawer-tab ${viewMode === "raw" ? "active" : ""}`} onClick={() => setViewMode("raw")}>
                  Plain text
                </button>
              </div>
            )}
            {viewMode === "key-value" && valueEntries ? (
              <div style={{border: "1px solid var(--border)", borderRadius: 4, overflow: "hidden"}}>
                <div style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, padding: "7px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-3)", fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em"}}>
                  <span>Key</span>
                  <span>Value</span>
                </div>
                {valueEntries.length === 0 ? (
                  <p style={{margin: 0, padding: 10, color: "var(--text-3)", fontSize: 12}}>Empty JSON object</p>
                ) : valueEntries.map((entry, index) => (
                  <div key={entry.id} style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, padding: 8, borderBottom: index < valueEntries.length - 1 ? "1px solid var(--border)" : undefined}}>
                    <span className="mono" style={{color: "var(--status-warn)", fontSize: 12, overflowWrap: "anywhere"}}>{entry.key}</span>
                    <span className="mono" style={{color: "var(--text-2)", fontSize: 12, overflowWrap: "anywhere"}}>{entry.value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <pre className="json-editor" data-testid="secret-value" style={{whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0}}>
                {shownText ?? "(empty)"}
              </pre>
            )}
            {value?.versionId && <span style={{fontSize: 11, color: "var(--text-3)"}}>Version: {value.versionId}</span>}
            {isBinary ? (
              <span style={{fontSize: 12, color: "var(--text-3)"}}>
                Binary secrets are read-only here: saving text would replace the binary value.
              </span>
            ) : canSet && (
              <button type="button" className="button" onClick={startEditing} disabled={!runtimeReachable} style={{alignSelf: "flex-start"}}>
                <Save size={13} />
                Edit value
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

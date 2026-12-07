import {useEffect, useRef, useState} from "react";
import {Inbox, Loader2, Send, Trash2} from "lucide-react";
import {
  deleteQueueMessage,
  purgeQueue,
  receiveQueueMessages,
  sendQueueMessage,
  type QueueMessage,
} from "@/api/cloudProxyClient";
import {useAccountId} from "@/lib/accountStore";
import {useRegion} from "@/lib/regionStore";
import type {CloudProvider, CloudServiceType} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";

interface SqsMessagingPanelProps {
  cloud: CloudProvider;
  service: CloudServiceType;
  resource?: CloudResource;
  runtimeReachable: boolean;
  /** The schema offers purgeQueue, so the panel shows its tab. */
  canPurge: boolean;
  onMessagesChanged?: () => void;
}

interface MessagingCopy {
  empty: string;
  intro: string;
  note?: string;
  receive: string;
  purgeTab: string;
  /** The runtime takes custom attributes on a message it is sent. */
  attributes: boolean;
}

/** How each cloud's messaging service names what these shared controls do. */
const MESSAGING_COPY: Record<CloudProvider, MessagingCopy> = {
  aws: {
    empty: "Select an SQS queue to send, receive, or purge its messages.",
    intro: "Send, peek, and delete messages on this queue without leaving the console.",
    receive: "A receive is a non-consuming peek: messages stay in the queue until you delete them here.",
    purgeTab: "Purge",
    attributes: true,
  },
  azure: {
    empty: "Select a queue to send, receive, or clear its messages.",
    intro: "Send, receive, and delete Azure Queue Storage messages here.",
    receive: "A receive hides each message for one second: delete it here, or it becomes visible again.",
    purgeTab: "Clear",
    attributes: false,
  },
  gcp: {
    empty: "Select a topic to publish to it and pull from its subscriptions.",
    intro: "Publish to this topic and pull from its subscriptions.",
    receive:
      "A receive pulls from every subscription of the topic. Delete acknowledges the message for its subscription; one left unacknowledged is delivered again after the ack deadline.",
    purgeTab: "Purge",
    attributes: true,
  },
  oci: {
    empty: "Select an OCI queue to send, receive, or delete its messages.",
    intro: "Send, receive, and delete OCI Queue messages here.",
    note: "Channels and long polling are not available here because these shared controls use immediate, unfiltered receives.",
    receive:
      "Receives use the queue visibility timeout. Delete a message here, or it becomes available again when a nonzero timeout expires.",
    purgeTab: "Purge",
    attributes: false,
  },
};

/** The resource kinds that hold messages: a queue, or a Pub/Sub topic. */
const MESSAGE_RESOURCE_TYPES = new Set(["queue", "fifo-queue", "topic"]);

type MessagingTab = "send" | "receive" | "purge";

export function SqsMessagingPanel({cloud, service, resource, runtimeReachable, canPurge, onMessagesChanged}: SqsMessagingPanelProps) {
  const copy = MESSAGING_COPY[cloud];
  const accountId = useAccountId();
  const region = useRegion();
  const [tab, setTab] = useState<MessagingTab>("send");
  const [body, setBody] = useState("");
  const [sendResult, setSendResult] = useState<{messageId: string} | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [maxMessages, setMaxMessages] = useState<number | "">(10);
  const [attrKey, setAttrKey] = useState("");
  const [attrValue, setAttrValue] = useState("");
  const [customAttributes, setCustomAttributes] = useState<Record<string, string>>({});
  const [messages, setMessages] = useState<QueueMessage[]>([]);
  const [hasPolled, setHasPolled] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [deletingHandle, setDeletingHandle] = useState<string | null>(null);
  const [confirmingHandle, setConfirmingHandle] = useState<string | null>(null);
  const returnFocusToHandle = useRef<string | null>(null);
  const [purgeConfirming, setPurgeConfirming] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);
  const [purged, setPurged] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setTab("send");
    setBody("");
    setSendResult(null);
    setSendError(null);
    setSending(false);
    setMaxMessages(10);
    setAttrKey("");
    setAttrValue("");
    setCustomAttributes({});
    setMessages([]);
    setHasPolled(false);
    setReceiveError(null);
    setReceiving(false);
    setDeletingHandle(null);
    setPurgeConfirming(false);
    setPurgeError(null);
    setPurging(false);
    setPurged(false);
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [accountId, region, cloud, resource?.id]);

  const isQueue = resource?.service === service && MESSAGE_RESOURCE_TYPES.has(resource.type);
  const canUseQueue = Boolean(isQueue && runtimeReachable);

  const changeTab = (next: MessagingTab) => {
    if (next === tab) return;
    setTab(next);
    setSendError(null);
    setReceiveError(null);
    setPurgeConfirming(false);
    setPurgeError(null);
    setPurged(false);
  };

  const submitSend = async () => {
    if (!resource || !canUseQueue || !body) return;
    setSendError(null);
    setSendResult(null);
    setSending(true);
    try {
      const result = await sendQueueMessage(cloud, service, resource.id, body, copy.attributes && Object.keys(customAttributes).length > 0 ? customAttributes : undefined);
      setSendResult({messageId: result.messageId});
      setBody("");
      setCustomAttributes({});
      onMessagesChanged?.();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Failed to send the message.");
    } finally {
      setSending(false);
    }
  };

  const loadMessages = async () => {
    if (!resource || !canUseQueue) return;
    setReceiveError(null);
    setReceiving(true);
    try {
      const received = await receiveQueueMessages(cloud, service, resource.id, maxMessages || 10);
      setMessages(received);
      setHasPolled(true);
      onMessagesChanged?.();
    } catch (error) {
      setReceiveError(error instanceof Error ? error.message : "Failed to receive messages.");
    } finally {
      setReceiving(false);
    }
  };

  const removeMessage = async (receiptHandle: string) => {
    if (!resource) return;
    setDeletingHandle(receiptHandle);
    try {
      await deleteQueueMessage(cloud, service, resource.id, receiptHandle);
      setMessages((current) => current.filter((message) => message.receiptHandle !== receiptHandle));
      onMessagesChanged?.();
    } catch (error) {
      setReceiveError(error instanceof Error ? error.message : "Failed to delete the message.");
    } finally {
      setDeletingHandle((current) => (current === receiptHandle ? null : current));
      setConfirmingHandle((current) => (current === receiptHandle ? null : current));
    }
  };

  const submitPurge = async () => {
    if (!resource || !canUseQueue || !canPurge) return;
    setPurgeError(null);
    setPurging(true);
    try {
      await purgeQueue(cloud, service, resource.id);
      setPurged(true);
      setPurgeConfirming(false);
      setMessages([]);
      onMessagesChanged?.();
    } catch (error) {
      setPurgeError(error instanceof Error ? error.message : "Failed to purge the queue.");
    } finally {
      setPurging(false);
    }
  };

  if (!resource || resource.service !== service) {
    return (
      <section className="table-panel">
        <div className="empty compact">
          <h2>Select a queue</h2>
          <p>{copy.empty}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="table-panel">
      <div className="dynamic-stage-header">
        <div>
          <p className="eyebrow">Queue actions</p>
          <h2><Send size={15} /> Messages</h2>
          <p className="muted compact-text">
            {copy.intro}
          </p>
          {copy.note && <p className="muted compact-text">{copy.note}</p>}
        </div>
        <span className={`runtime-state ${canUseQueue ? "ready" : "pending"}`}>
          {canUseQueue ? "Ready" : runtimeReachable ? "Not a queue" : "Runtime unavailable"}
        </span>
      </div>

      <div className="resource-create-inline">
        <div className="drawer-tabs">
          <button type="button" className={`drawer-tab ${tab === "send" ? "active" : ""}`} onClick={() => changeTab("send")}>
            <Send size={13} /> Send
          </button>
          <button type="button" className={`drawer-tab ${tab === "receive" ? "active" : ""}`} onClick={() => changeTab("receive")}>
            <Inbox size={13} /> Receive
          </button>
          {canPurge && (
            <button type="button" className={`drawer-tab ${tab === "purge" ? "active" : ""}`} onClick={() => changeTab("purge")}>
              <Trash2 size={13} /> {copy.purgeTab}
            </button>
          )}
        </div>

        {tab === "send" && (
          <>
            <div style={{ marginBottom: "16px" }}>
              <label className="metric-label" htmlFor="sqs-message-body" style={{ display: "block", marginBottom: "6px" }}>Message body</label>
              <textarea
                id="sqs-message-body"
                className="json-editor"
                value={body}
                disabled={sending}
                onChange={(event) => setBody(event.target.value)}
                spellCheck={false}
                placeholder="Message body"
                style={{minHeight: 120, width: "100%", display: "block"}}
              />
            </div>

            {copy.attributes && <div style={{ marginBottom: "16px" }}>
              <label className="metric-label" style={{ display: "block", marginBottom: "6px" }}>Custom attributes</label>
              <div style={{display: "flex", gap: "8px", marginBottom: "8px"}}>
                <input aria-label="Attribute key"
                  type="text"
                  className="button"
                  placeholder="Key"
                  value={attrKey}
                  onChange={(e) => setAttrKey(e.target.value)}
                  disabled={sending}
                  maxLength={256}
                  style={{flex: 1, cursor: "text", padding: "4px 8px", minHeight: 32}}
                />
              <input aria-label="Attribute value"
                type="text"
                className="button"
                placeholder="Value"
                value={attrValue}
                onChange={(e) => setAttrValue(e.target.value)}
                disabled={sending}
                style={{flex: 1, cursor: "text", padding: "4px 8px", minHeight: 32}}
              />
              <button
                className="button"
                type="button"
                disabled={!attrKey.trim() || !attrValue.trim() || Object.keys(customAttributes).length >= 10 || sending}
                title={Object.keys(customAttributes).length >= 10 ? "Maximum 10 attributes allowed" : ""}
                onClick={() => {
                  setCustomAttributes(prev => Object.fromEntries(
                    Object.entries(prev).concat([[attrKey.trim(), attrValue]])
                  ));
                  setAttrKey("");
                  setAttrValue("");
                }}
              >
                Add attribute
              </button>
            </div>
            {Object.keys(customAttributes).length > 0 && (
              <ul className="muted compact-text" style={{listStyle: "none", padding: 0, marginBottom: "16px"}}>
                {Object.entries(customAttributes).map(([k, v]) => (
                  <li key={k} style={{display: "flex", justifyContent: "space-between", alignItems: "center", background: "var(--bg-muted)", padding: "4px 8px", borderRadius: "4px", marginBottom: "4px"}}>
                    <span style={{wordBreak: "break-all"}}><strong>{k}</strong>: {v}</span>
                    <button
                      className="button"
                      type="button"
                      disabled={sending}
                      aria-label="Remove attribute"
                      style={{padding: "2px 4px", minWidth: "unset"}}
                      onClick={() => {
                        setCustomAttributes(prev => Object.fromEntries(
                          Object.entries(prev).filter(([key]) => key !== k)
                        ));
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            </div>}

            <button
              className="button primary"
              type="button"
              disabled={!canUseQueue || !body || sending}
              onClick={() => void submitSend()}
            >
              {sending ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
              {sending ? "Sending" : "Send"}
            </button>
            {sendError && <p className="error-text compact-text">{sendError}</p>}
            {sendResult && (
              <p className="muted compact-text">
                Sent. Message ID <code>{sendResult.messageId}</code>
              </p>
            )}
          </>
        )}

        {tab === "receive" && (
          <>
            <p className="muted compact-text">
              {copy.receive}
            </p>
            <label className="metric-label" htmlFor="sqs-max-messages">Max messages (up to 10)</label>
            <input
              id="sqs-max-messages"
              type="number"
              className="button"
              value={maxMessages}
              min={1}
              max={10}
              disabled={!canUseQueue || receiving}
              aria-label="Max messages to receive"
              style={{width: 64, padding: "2px 6px", textAlign: "center", marginBottom: 12, display: "block"}}
              onChange={(event) => {
                if (event.target.value === "") {
                  setMaxMessages("");
                } else {
                  const parsed = parseInt(event.target.value, 10);
                  if (!isNaN(parsed)) setMaxMessages(parsed);
                }
              }}
              onBlur={(event) => {
                const val = parseInt(event.target.value, 10);
                const clamped = isNaN(val) ? 1 : Math.min(10, Math.max(1, val));
                setMaxMessages(clamped);
              }}
            />
            <button
              className="button primary"
              type="button"
              disabled={!canUseQueue || receiving}
              onClick={() => void loadMessages()}
            >
              {receiving ? <Loader2 size={13} className="spin" /> : <Inbox size={13} />}
              {receiving ? "Receiving" : "Receive messages"}
            </button>
            {receiveError && <p className="error-text compact-text">{receiveError}</p>}
            {!receiving && messages.length === 0 && !hasPolled && (
              <p className="muted compact-text">No messages received yet. Click &ldquo;Receive messages&rdquo; to poll the queue.</p>
            )}
            {!receiving && messages.length === 0 && hasPolled && (
              <p className="muted compact-text"><strong>0</strong> messages received.</p>
            )}
            {!receiving && messages.length > 0 && (
              <p className="muted compact-text">
                <strong>{messages.length}</strong> message{messages.length !== 1 ? "s" : ""} received.
              </p>
            )}
            {messages.map((message) => (
              <div className="inspector-section" key={message.receiptHandle}>
                <div className="inspector-section-header">
                  <p className="metric-label">
                    <code>{message.messageId}</code>
                  </p>
                  {confirmingHandle === message.receiptHandle ? (
                    <div className="table-confirm-actions">
                      <span>Delete this message?</span>
                      <button
                        className="button danger compact"
                        type="button"
                        disabled={deletingHandle === message.receiptHandle}
                        onClick={() => void removeMessage(message.receiptHandle)}
                      >
                        {deletingHandle === message.receiptHandle && <Loader2 size={13} className="spin" />}
                        Confirm
                      </button>
                      <button
                        className="button compact"
                        type="button"
                        autoFocus
                        disabled={deletingHandle === message.receiptHandle}
                        onClick={() => {
                          returnFocusToHandle.current = message.receiptHandle;
                          setConfirmingHandle(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      ref={(el) => {
                        if (el && returnFocusToHandle.current === message.receiptHandle) {
                          returnFocusToHandle.current = null;
                          el.focus();
                        }
                      }}
                      className="button"
                      type="button"
                      onClick={() => setConfirmingHandle(message.receiptHandle)}
                    >
                      <Trash2 size={13} />
                      Delete
                    </button>
                  )}
                </div>
                <pre className="invoke-result success">{message.body}</pre>
                {message.messageAttributes && Object.keys(message.messageAttributes).length > 0 && (
                  <details style={{marginTop: 4}}>
                    <summary className="metric-label" style={{cursor: "pointer", userSelect: "none"}}>
                      Custom Attributes ({Object.keys(message.messageAttributes).length})
                    </summary>
                    <table style={{width: "100%", borderCollapse: "collapse", marginTop: 4, fontSize: "0.8em"}}>
                      <tbody>
                        {Object.entries(message.messageAttributes).map(([key, attribute]) => (
                          <tr key={key}>
                            <td className="metric-label" style={{paddingRight: 12, verticalAlign: "top", whiteSpace: "nowrap"}}>{key}</td>
                            <td className="metric-label" style={{paddingRight: 12, verticalAlign: "top", whiteSpace: "nowrap"}}>{attribute.dataType}</td>
                            <td><code style={{wordBreak: "break-all"}}>{attribute.value}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
                {message.attributes && Object.keys(message.attributes).length > 0 && (
                  <details style={{marginTop: 4}}>
                    <summary className="metric-label" style={{cursor: "pointer", userSelect: "none"}}>
                      System Attributes ({Object.keys(message.attributes).length})
                    </summary>
                    <table style={{width: "100%", borderCollapse: "collapse", marginTop: 4, fontSize: "0.8em"}}>
                      <tbody>
                        {Object.entries(message.attributes).map(([key, value]) => (
                          <tr key={key}>
                            <td className="metric-label" style={{paddingRight: 12, verticalAlign: "top", whiteSpace: "nowrap"}}>{key}</td>
                            <td><code style={{wordBreak: "break-all"}}>{value}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
              </div>
            ))}
          </>
        )}

        {tab === "purge" && canPurge && (
          <>
            <p className="muted compact-text">
              Purging deletes every message currently in this queue. This cannot be undone.
            </p>
            {!purgeConfirming ? (
              <button
                className="button"
                type="button"
                disabled={!canUseQueue}
                onClick={() => setPurgeConfirming(true)}
              >
                <Trash2 size={13} /> Purge queue
              </button>
            ) : (
              <div className="resource-create-inline">
                <p className="error-text compact-text">
                  Delete all messages in {resource.name}? This cannot be undone.
                </p>
                <button
                  className="button primary"
                  type="button"
                  disabled={purging}
                  onClick={() => void submitPurge()}
                >
                  {purging ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
                  {purging ? "Purging" : "Confirm purge"}
                </button>
                <button className="button" type="button" disabled={purging} onClick={() => setPurgeConfirming(false)}>
                  Cancel
                </button>
              </div>
            )}
            {purgeError && <p className="error-text compact-text">{purgeError}</p>}
            {purged && <p className="muted compact-text">Queue purged.</p>}
          </>
        )}
      </div>
    </section>
  );
}

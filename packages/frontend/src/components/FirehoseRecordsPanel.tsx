import {useEffect, useRef, useState} from "react";
import {Loader2, Send} from "lucide-react";
import {putStreamMessages} from "@/api/cloudProxyClient";
import {useAccountId} from "@/lib/accountStore";
import {useRegion} from "@/lib/regionStore";
import type {CloudProvider} from "@/types/cloud";
import type {CloudResource} from "@/types/resource";

interface FirehoseRecordsPanelProps {
  cloud: CloudProvider;
  resource?: CloudResource;
  runtimeReachable: boolean;
}

export function FirehoseRecordsPanel({cloud, resource, runtimeReachable}: FirehoseRecordsPanelProps) {
  const accountId = useAccountId();
  const region = useRegion();
  const [value, setValue] = useState("");
  const [putting, setPutting] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activePut = useRef<object | null>(null);

  useEffect(() => {
    activePut.current = null;
    setValue("");
    setPutting(false);
    setDelivered(false);
    setError(null);
  }, [accountId, region, cloud, resource?.id]);

  const isDeliveryStream = resource?.service === "firehose" && resource.type === "firehose-delivery-stream";
  const canPut = Boolean(isDeliveryStream && runtimeReachable);

  const submit = async () => {
    if (!resource || !canPut || !value) return;
    setError(null);
    setDelivered(false);
    setPutting(true);
    const request = {};
    activePut.current = request;
    try {
      const result = await putStreamMessages(cloud, "firehose", resource.id, [{value}]);
      if (activePut.current !== request) return;
      const failure = result.entries.find((entry) => entry.error || entry.errorMessage);
      if (result.failures > 0 || failure) {
        setError(failure?.errorMessage ?? failure?.error ?? "The record was not accepted.");
        return;
      }
      setDelivered(true);
      setValue("");
    } catch (caught) {
      if (activePut.current !== request) return;
      setError(caught instanceof Error ? caught.message : "Failed to put the record.");
    } finally {
      if (activePut.current === request) {
        activePut.current = null;
        setPutting(false);
      }
    }
  };

  if (!resource || resource.service !== "firehose") {
    return (
      <section className="table-panel">
        <div className="empty compact">
          <h2>Select a delivery stream</h2>
          <p>Select a delivery stream to put a record on it.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="table-panel">
      <div className="dynamic-stage-header">
        <div>
          <p className="eyebrow">Delivery stream actions</p>
          <h2><Send size={15} /> Put record</h2>
          <p className="muted compact-text">
            Records are buffered and delivered to the destination when the buffer size or interval is reached.
          </p>
        </div>
        <span className={`runtime-state ${canPut ? "ready" : "pending"}`}>
          {canPut ? "Ready" : runtimeReachable ? "Not a delivery stream" : "Runtime unavailable"}
        </span>
      </div>

      <div className="resource-create-inline">
        <div style={{marginBottom: "16px"}}>
          <label className="metric-label" htmlFor="firehose-record-value" style={{display: "block", marginBottom: "6px"}}>
            Record data
          </label>
          <textarea
            id="firehose-record-value"
            className="json-editor"
            value={value}
            disabled={putting}
            onChange={(event) => setValue(event.target.value)}
            spellCheck={false}
            placeholder="Record data"
            style={{minHeight: 120, width: "100%", display: "block"}}
          />
        </div>
        <button className="button primary" type="button" disabled={!canPut || !value || putting} onClick={() => void submit()}>
          {putting ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
          {putting ? "Putting" : "Put record"}
        </button>
        {error && <p className="error-text compact-text">{error}</p>}
        {delivered && <p className="muted compact-text">Record accepted and buffered for delivery.</p>}
      </div>
    </section>
  );
}

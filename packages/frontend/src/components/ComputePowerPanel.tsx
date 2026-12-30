import {useEffect, useRef, useState} from "react";
import {Loader2, Power} from "lucide-react";
import {powerComputeResource, type ComputePowerAction, type PowerService} from "@/api/cloudProxyClient";
import {capabilityEnabled, capabilityFor} from "@/lib/capabilities";
import type {CloudResource} from "@/types/resource";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";

interface ComputePowerPanelProps {
  resource?: CloudResource;
  capabilities: Array<CapabilitySchema<ResourceActionName>>;
  onChanged: () => void;
}

const ACTIONS: Array<{action: ComputePowerAction; fallbackLabel: string}> = [
  {action: "start", fallbackLabel: "Start"},
  {action: "stop", fallbackLabel: "Stop"},
  {action: "reboot", fallbackLabel: "Restart"},
];

/** Azure reports `running`, GCP `RUNNING`, OCI Container Instances `ACTIVE`; anything else counts as not running. */
function isRunning(resource: CloudResource): boolean {
  const status = resource.status?.toLowerCase();
  return status === "running" || status === "active";
}

export function ComputePowerPanel({resource, capabilities, onChanged}: ComputePowerPanelProps) {
  const [pending, setPending] = useState<ComputePowerAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const currentId = useRef(resource?.id);

  useEffect(() => {
    currentId.current = resource?.id;
    setPending(null);
    setError(null);
  }, [resource?.id]);

  const offered = ACTIONS.map((entry) => ({...entry, capability: capabilityFor(capabilities, entry.action)}))
    .filter((entry) => entry.capability);
  const isPipe = resource?.service === "pipes";
  if (!resource || (resource.type !== "instance" && resource.type !== "pipe") || offered.length === 0) return null;

  const stateKnown = resource.status != null;
  const running = isRunning(resource);
  // An unknown state (Azure could not read the power state) is not evidence the VM is stopped.
  const appliesNow = (action: ComputePowerAction) => !stateKnown || (action === "start" ? !running : running);

  const run = async (action: ComputePowerAction) => {
    const id = resource.id;
    const stale = () => currentId.current !== id;
    setPending(action);
    setError(null);
    try {
      const powerService: PowerService | undefined =
        resource.service === "containers" ? "containers" : resource.service === "pipes" ? "pipes" : undefined;
      await (powerService
        ? powerComputeResource(resource.cloud, id, action, undefined, powerService)
        : powerComputeResource(resource.cloud, id, action));
      onChanged();
    } catch (err) {
      if (!stale()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!stale()) setPending(null);
    }
  };

  return (
    <section className="table-panel">
      <div className="dynamic-stage-header">
        <div>
          <p className="eyebrow">{isPipe ? "Pipe actions" : "Instance actions"}</p>
          <h2><Power size={15}/> {isPipe ? "Pipe state" : "Power state"}</h2>
          <p className="muted compact-text">Current state: {resource.status ?? "unknown"}</p>
        </div>
      </div>
      <div className="resource-create-inline">
        {offered.map(({action, fallbackLabel, capability}) => (
          <button
            key={action}
            className="button"
            type="button"
            title={resource.unavailableActions?.[action] ?? capability?.reason}
            disabled={!capabilityEnabled(capability) || pending !== null || !appliesNow(action) || Boolean(resource.unavailableActions?.[action])}
            onClick={() => void run(action)}
          >
            {pending === action ? <Loader2 size={13} className="spin"/> : null} {capability?.label ?? fallbackLabel}
          </button>
        ))}
        {error && <p className="form-error">{error}</p>}
      </div>
    </section>
  );
}

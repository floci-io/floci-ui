import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { purgeQueue } from "@/api/cloudProxyClient";
import { capabilityEnabled } from "@/lib/capabilities";
import type { CloudProvider, CloudServiceType } from "@/types/cloud";
import type { CloudResource } from "@/types/resource";
import type { CapabilitySchema, ResourceActionName } from "@/types/schema";

export interface TaskQueuePanelProps {
  cloud: CloudProvider;
  service: CloudServiceType;
  resource: CloudResource;
  capability?: CapabilitySchema<ResourceActionName>;
  runtimeReachable: boolean;
  onPurged?: () => void;
}

export function TaskQueuePanel({ cloud, service, resource, capability, runtimeReachable, onPurged }: TaskQueuePanelProps) {
  const [confirming, setConfirming] = useState(false);
  const canPurge = runtimeReachable && capabilityEnabled(capability);
  const purge = useMutation({
    mutationFn: () => purgeQueue(cloud, service, resource.id),
    onSuccess: () => {
      setConfirming(false);
      onPurged?.();
    },
  });

  if (!capability) return null;

  return (
    <section className="table-panel">
      <div className="input-row resource-table-bar">
        <div>
          <p className="eyebrow">Queue tasks</p>
          <span className="muted">
            {purge.isSuccess ? `Purged ${resource.name}.` : "Purging deletes every task in the queue."}
          </span>
        </div>
        <div className="resource-table-tools">
          {confirming ? (
            <>
              <span className="muted">Purge {resource.name}? This cannot be undone.</span>
              <button className="button danger" type="button" disabled={!canPurge || purge.isPending} onClick={() => purge.mutate()}>
                <Trash2 size={14} />
                {purge.isPending ? "Purging..." : "Purge"}
              </button>
              <button
                className="button"
                type="button"
                disabled={purge.isPending}
                onClick={() => {
                  setConfirming(false);
                  purge.reset();
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              className="button"
              type="button"
              disabled={!canPurge}
              title={capability.reason}
              onClick={() => {
                purge.reset();
                setConfirming(true);
              }}
            >
              <Trash2 size={14} />
              Purge queue
            </button>
          )}
        </div>
      </div>
      {purge.isError && (
        <div role="alert" className="error-text compact-text" style={{ padding: "0 16px 12px" }}>
          {purge.error instanceof Error ? purge.error.message : "Failed to purge the queue."}
        </div>
      )}
    </section>
  );
}

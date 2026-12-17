import { useEffect, useState } from "react";
import { Camera, Loader2, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createDatabaseSnapshot,
  deleteDatabaseSnapshot,
  listDatabaseSnapshots,
  restoreDatabaseSnapshot,
} from "@/api/cloudProxyClient";
import { HttpError } from "@/api/HttpClient";
import { isExplorerListKey, useCloudQueryScope } from "@/api/queries/cloudQueries";
import { EmptyState } from "@/components/EmptyState";
import { capabilityEnabled } from "@/lib/capabilities";
import type { CloudProvider } from "@/types/cloud";
import type { CloudResource, DatabaseSnapshot } from "@/types/resource";
import type { CapabilitySchema, DatabaseActionName } from "@/types/schema";

export interface DatabaseSnapshotsPanelProps {
  cloud: CloudProvider;
  instances: CloudResource[];
  listCapability?: CapabilitySchema<DatabaseActionName>;
  createCapability?: CapabilitySchema<DatabaseActionName>;
  deleteCapability?: CapabilitySchema<DatabaseActionName>;
  restoreCapability?: CapabilitySchema<DatabaseActionName>;
  runtimeReachable: boolean;
}

// An instance id holds 63 characters at most; "-restored" takes 9 of them.
const MAX_SOURCE_LENGTH = 54;

export function DatabaseSnapshotsPanel({
  cloud,
  instances,
  listCapability,
  createCapability,
  deleteCapability,
  restoreCapability,
  runtimeReachable,
}: DatabaseSnapshotsPanelProps) {
  const qc = useQueryClient();
  const scope = useCloudQueryScope(cloud);
  const [sourceInstance, setSourceInstance] = useState("");
  const [snapshotId, setSnapshotId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [restoreInstanceId, setRestoreInstanceId] = useState("");
  const [restoreInstanceClass, setRestoreInstanceClass] = useState("");
  const [restoredInstance, setRestoredInstance] = useState<string | null>(null);

  const canList = runtimeReachable && capabilityEnabled(listCapability);
  const canCreate = runtimeReachable && capabilityEnabled(createCapability);
  const canDelete = runtimeReachable && capabilityEnabled(deleteCapability);
  const canRestore = runtimeReachable && capabilityEnabled(restoreCapability);

  const snapshotsQuery = useQuery({
    queryKey: ["database-snapshots", cloud, ...scope],
    queryFn: ({ signal }) => listDatabaseSnapshots(cloud, undefined, signal),
    enabled: canList,
  });

  const createMut = useMutation({
    mutationFn: (input: { instanceIdentifier: string; snapshotIdentifier: string }) =>
      createDatabaseSnapshot(cloud, input),
    onSuccess: () => {
      setSourceInstance("");
      setSnapshotId("");
      setCreateOpen(false);
      void qc.invalidateQueries({ queryKey: ["database-snapshots", cloud] });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (snapshotIdentifier: string) => deleteDatabaseSnapshot(cloud, snapshotIdentifier),
    onSuccess: () => {
      setConfirmDelete(null);
      void qc.invalidateQueries({ queryKey: ["database-snapshots", cloud] });
    },
  });

  const restoreMut = useMutation({
    mutationFn: (input: { snapshotIdentifier: string; instanceIdentifier: string; instanceClass?: string }) =>
      restoreDatabaseSnapshot(cloud, input.snapshotIdentifier, {
        instanceIdentifier: input.instanceIdentifier,
        ...(input.instanceClass ? { instanceClass: input.instanceClass } : {}),
      }),
    onSuccess: (instance) => {
      setRestoreTarget(null);
      setRestoredInstance(instance.name || instance.id);
      void qc.invalidateQueries({
        predicate: (query) => isExplorerListKey(query.queryKey, cloud, "database"),
      });
    },
  });

  const busy = deleteMut.isPending || restoreMut.isPending;

  // Snapshot names repeat across accounts and regions, so an open confirmation or form must not follow a switch.
  const scopeKey = scope.join("|");
  useEffect(() => {
    setConfirmDelete(null);
    setRestoreTarget(null);
    setRestoredInstance(null);
  }, [scopeKey]);

  const openRestore = (snapshot: DatabaseSnapshot) => {
    setConfirmDelete(null);
    deleteMut.reset();
    restoreMut.reset();
    setRestoredInstance(null);
    setRestoreTarget(snapshot.name);
    setRestoreInstanceId(snapshot.instanceIdentifier ? `${snapshot.instanceIdentifier.slice(0, MAX_SOURCE_LENGTH)}-restored` : "");
    setRestoreInstanceClass("");
  };

  const openDeleteConfirm = (snapshot: DatabaseSnapshot) => {
    setRestoreTarget(null);
    restoreMut.reset();
    deleteMut.reset();
    setConfirmDelete(snapshot.name);
  };

  const handleRestoreSubmit = (e: React.FormEvent, snapshotIdentifier: string) => {
    e.preventDefault();
    const instanceIdentifier = restoreInstanceId.trim();
    if (!instanceIdentifier || !canRestore || restoreMut.isPending) return;
    restoreMut.mutate({
      snapshotIdentifier,
      instanceIdentifier,
      instanceClass: restoreInstanceClass.trim() || undefined,
    });
  };

  const handleSourceChange = (newInstance: string) => {
    setSourceInstance(newInstance);
    if (newInstance) {
      setSnapshotId(`${newInstance}-snapshot-${Date.now()}`);
    } else {
      setSnapshotId("");
    }
  };

  const isFormValid = Boolean(sourceInstance.trim() && snapshotId.trim());

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFormValid || !canCreate || createMut.isPending) return;
    createMut.mutate({
      instanceIdentifier: sourceInstance.trim(),
      snapshotIdentifier: snapshotId.trim(),
    });
  };

  const getErrorMessage = (error: unknown): string => {
    if (
      error instanceof HttpError &&
      typeof error.body === "object" &&
      error.body !== null &&
      "code" in error.body &&
      (error.body as { code?: unknown }).code === "operation_not_implemented"
    ) {
      return "Snapshot creation is available in Floci UI, but the selected Floci runtime does not implement CreateDBSnapshot.";
    }
    if (error instanceof Error) {
      return error.message;
    }
    return "Snapshot creation failed.";
  };

  return (
    <section className="table-panel">
      <div className="input-row resource-table-bar">
        <div>
          <p className="eyebrow">Database snapshots</p>
          <span className="muted">
            {snapshotsQuery.data ? `${snapshotsQuery.data.length} snapshots` : "Snapshots"}
          </span>
        </div>
        <div className="resource-table-tools">
          <button
            className="button"
            type="button"
            disabled={!canCreate}
            title={createCapability?.reason}
            onClick={() => setCreateOpen((open) => !open)}
          >
            <Plus size={14} />
            Create DB snapshot
          </button>
          <button
            className="button"
            type="button"
            disabled={!canList || snapshotsQuery.isFetching}
            onClick={() => snapshotsQuery.refetch()}
          >
            <RefreshCw size={14} />
            {snapshotsQuery.isFetching ? "Loading" : "Refresh"}
          </button>
        </div>
      </div>

      {createOpen && (
        <div className="resource-create-inline" style={{ margin: "10px 12px 16px" }}>
          <form onSubmit={handleCreateSubmit} className="dynamic-form">
            <div className="form-group">
              <label className="form-label" htmlFor="source-instance-select">
                Source Instance *
              </label>
              <select
                id="source-instance-select"
                className="input"
                required
                value={sourceInstance}
                onChange={(e) => handleSourceChange(e.target.value)}
              >
                <option value="">Select a DB instance</option>
                {instances.map((inst) => (
                  <option key={inst.id} value={inst.name}>
                    {inst.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="snapshot-id-input">
                Snapshot Identifier *
              </label>
              <input
                id="snapshot-id-input"
                className="input"
                type="text"
                required
                value={snapshotId}
                onChange={(e) => setSnapshotId(e.target.value)}
                placeholder="e.g. my-db-snapshot-1"
              />
            </div>

            {createMut.isError && (
              <div role="alert" className="error-text compact-text" style={{ marginTop: 8 }}>
                {getErrorMessage(createMut.error)}
              </div>
            )}

            <div className="form-actions" style={{ marginTop: 12 }}>
              <button
                className="button primary"
                type="submit"
                disabled={!canCreate || !isFormValid || createMut.isPending}
                title={createCapability?.reason}
              >
                {createMut.isPending ? "Creating…" : "Create snapshot"}
              </button>
              <button
                className="button"
                type="button"
                disabled={createMut.isPending}
                onClick={() => {
                  setCreateOpen(false);
                  createMut.reset();
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {restoredInstance && (
        <p role="status" className="muted compact-text" style={{ padding: "0 16px" }}>
          Restoring {restoredInstance}. It is listed under Instances while it starts.
        </p>
      )}

      {!canList ? (
        <p className="muted compact-text" style={{ padding: "16px" }}>
          {listCapability?.reason ?? "Snapshot listing is not available."}
        </p>
      ) : snapshotsQuery.isLoading ? (
        <div className="empty compact">
          <Loader2 size={18} className="spin" />
          <p>Loading snapshots…</p>
        </div>
      ) : snapshotsQuery.isError ? (
        <div role="alert" className="error-text compact-text" style={{ padding: "16px" }}>
          {snapshotsQuery.error instanceof Error
            ? snapshotsQuery.error.message
            : "Failed to load database snapshots."}
        </div>
      ) : (snapshotsQuery.data?.length ?? 0) === 0 ? (
        <EmptyState
          icon={Camera}
          title="No snapshots"
          description="No snapshots returned for this account."
        />
      ) : (
        <div className="snapshot-list" style={{ padding: "0 12px 12px" }}>
          {snapshotsQuery.data?.map((snapshot) => (
            <div key={snapshot.id || snapshot.name}>
              <div className="snapshot-row">
                <div>
                  <strong>{snapshot.name}</strong>
                  <span>
                    {snapshot.instanceIdentifier
                      ? `Instance: ${snapshot.instanceIdentifier}`
                      : "Unknown instance"}
                    {snapshot.createdAt
                      ? ` · ${snapshot.createdAt}`
                      : " · No creation timestamp"}
                    {snapshot.engine ? ` · ${snapshot.engine}` : ""}
                    {snapshot.version ? ` (${snapshot.version})` : ""}
                  </span>
                </div>
                <div className="resource-table-tools">
                  <span className="badge neutral">
                    {snapshot.status ?? "unknown"}
                  </span>
                  {confirmDelete === snapshot.name ? (
                    <>
                      <span className="muted">Delete {snapshot.name}? This cannot be undone.</span>
                      <button
                        className="button danger"
                        type="button"
                        disabled={!canDelete || deleteMut.isPending}
                        onClick={() => deleteMut.mutate(snapshot.name)}
                      >
                        <Trash2 size={14} />
                        {deleteMut.isPending ? "Deleting..." : "Delete"}
                      </button>
                      <button
                        className="button"
                        type="button"
                        disabled={deleteMut.isPending}
                        onClick={() => {
                          setConfirmDelete(null);
                          deleteMut.reset();
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="button"
                        type="button"
                        disabled={!canRestore || busy}
                        title={restoreCapability?.reason}
                        onClick={() => openRestore(snapshot)}
                      >
                        <RotateCcw size={14} />
                        Restore
                      </button>
                      <button
                        className="button"
                        type="button"
                        disabled={!canDelete || busy}
                        title={deleteCapability?.reason}
                        onClick={() => openDeleteConfirm(snapshot)}
                      >
                        <Trash2 size={14} />
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>

              {confirmDelete === snapshot.name && deleteMut.isError && (
                <div role="alert" className="error-text compact-text" style={{ margin: "0 0 8px" }}>
                  {deleteMut.error instanceof Error ? deleteMut.error.message : "Snapshot deletion failed."}
                </div>
              )}

              {restoreTarget === snapshot.name && (
                <div className="resource-create-inline" style={{ margin: "4px 0 12px" }}>
                  <form onSubmit={(e) => handleRestoreSubmit(e, snapshot.name)} className="dynamic-form">
                    <div className="form-group">
                      <label className="form-label" htmlFor="restore-instance-id-input">
                        New DB Instance Identifier *
                      </label>
                      <input
                        id="restore-instance-id-input"
                        className="input"
                        type="text"
                        required
                        value={restoreInstanceId}
                        onChange={(e) => setRestoreInstanceId(e.target.value)}
                        placeholder="e.g. orders-db-restored"
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label" htmlFor="restore-instance-class-input">
                        DB Instance Class
                      </label>
                      <input
                        id="restore-instance-class-input"
                        className="input"
                        type="text"
                        value={restoreInstanceClass}
                        onChange={(e) => setRestoreInstanceClass(e.target.value)}
                        placeholder="Same as the snapshot"
                      />
                    </div>

                    {restoreMut.isError && (
                      <div role="alert" className="error-text compact-text" style={{ marginTop: 8 }}>
                        {restoreMut.error instanceof Error ? restoreMut.error.message : "Snapshot restore failed."}
                      </div>
                    )}

                    <div className="form-actions" style={{ marginTop: 12 }}>
                      <button
                        className="button primary"
                        type="submit"
                        disabled={!canRestore || !restoreInstanceId.trim() || restoreMut.isPending}
                        title={restoreCapability?.reason}
                      >
                        {restoreMut.isPending ? "Restoring…" : "Restore DB instance"}
                      </button>
                      <button
                        className="button"
                        type="button"
                        disabled={restoreMut.isPending}
                        onClick={() => {
                          setRestoreTarget(null);
                          restoreMut.reset();
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

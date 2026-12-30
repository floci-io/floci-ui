import {optionsFromRows} from "@/lib/resourceOptions";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Info, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createCloudResource,
  clearEmailInbox,
  deleteCloudResource,
  emptyStorageBucket,
  getCloudResource,
  getServiceSchema,
  listCloudResources,
  updateCloudResource,
} from "@/api/cloudProxyClient";
import { DynamicFormRenderer } from "@/components/DynamicFormRenderer";
import { ResourceInspector } from "@/components/ResourceInspector";
import { ResourceTable } from "@/components/ResourceTable";
import { StorageObjectBrowser } from "@/components/StorageObjectBrowser";
import {deleteWarning} from '@/lib/deleteWarning';
import { displayNameOf, namesUnavailableOf } from "@/lib/displayName";
import { getPath } from "@/lib/resourcePath";
import { deleteWaves } from "@/lib/deleteOrder";
import {
  capabilityAppliesToType,
  capabilityEnabled,
  capabilityFor,
  normalizeCapabilities,
  withRuntimeState,
  withServiceAvailability,
} from "@/lib/capabilities";
import type {
  CloudAvailability,
  CloudProvider,
  CloudServiceType,
  CloudStatus,
} from "@/types/cloud";
import type { CloudResource, StorageObject } from "@/types/resource";
import type { ServiceSchema } from "@/types/schema";
import { dataExplorerPath } from "@/lib/dataExplorer";
import { useAccountId } from "@/lib/accountStore";
import { useRegion } from "@/lib/regionStore";
import { CreateRdsInstanceForm } from "@/components/CreateRdsInstanceForm";
import { lazyPanel } from "@/lib/lazyPanel";
import { activeListFilters, filterOptions, filterValueOf, listFiltersOf } from "@/lib/listFilters";
import { isPaymentKey } from "@/lib/paymentCryptography";
import { ModalOverlay } from "@/components/ModalOverlay";
import {
  storageObjectsKey,
  storageObjectWriteKey,
  storageTargetKey as targetKey,
  writeLandsIn,
  type StorageTarget,
} from "@/lib/storageQueryKeys";
import { cloudQueryKeys } from "@/api/queries/cloudQueries";

const ComputePanel = lazyPanel(() => import("@/components/ComputePanel").then((m) => m.ComputePanel));
const ComputePowerPanel = lazyPanel(() => import("@/components/ComputePowerPanel").then((m) => m.ComputePowerPanel));
const LaunchInstanceForm = lazyPanel(() => import("@/components/ComputePanel").then((m) => m.LaunchInstanceForm));
const NetworkingPanel = lazyPanel(() => import("@/components/NetworkingPanel").then((m) => m.NetworkingPanel));
const ServerlessInvokePanel = lazyPanel(() => import("@/components/ServerlessInvokePanel").then((m) => m.ServerlessInvokePanel));
const WorkflowExecutionsPanel = lazyPanel(() => import("@/components/WorkflowExecutionsPanel").then((m) => m.WorkflowExecutionsPanel));
const TaskQueuePanel = lazyPanel(() => import("@/components/TaskQueuePanel").then((m) => m.TaskQueuePanel));
const DatabaseSnapshotsPanel = lazyPanel(() => import("@/components/DatabaseSnapshotsPanel").then((m) => m.DatabaseSnapshotsPanel));
const AppConfigPanel = lazyPanel(() => import("@/components/AppConfigPanel").then((m) => m.AppConfigPanel));
const KmsCryptoPanel = lazyPanel(() => import("@/components/KmsCryptoPanel").then((m) => m.KmsCryptoPanel));
const PaymentCryptographyPanel = lazyPanel(() => import("@/components/PaymentCryptographyPanel").then((m) => m.PaymentCryptographyPanel));
const AzureKeyVaultPanel = lazyPanel(() => import("@/components/AzureKeyVaultPanel").then((m) => m.AzureKeyVaultPanel));
const EventGridSubscriptionsPanel = lazyPanel(() => import("@/components/EventGridSubscriptionsPanel").then((m) => m.EventGridSubscriptionsPanel));
const OciGovernancePanel = lazyPanel(() => import("@/components/OciGovernancePanel").then((m) => m.OciGovernancePanel));
/** When a container instance is read again after a power action, in milliseconds. */
const POWER_SETTLE_REFRESH_MS = [3000, 8000];
const OciContainerLogsPanel = lazyPanel(() => import("@/components/OciContainerLogsPanel").then((m) => m.OciContainerLogsPanel));
const AzureWebAppPanel = lazyPanel(() => import("@/components/AzureWebAppPanel").then((m) => m.AzureWebAppPanel));
const OciParPanel = lazyPanel(() => import("@/components/OciParPanel").then((m) => m.OciParPanel));
const OciRegistryImagesPanel = lazyPanel(() => import("@/components/OciRegistryImagesPanel").then((m) => m.OciRegistryImagesPanel));
const GcpProjectPanel = lazyPanel(() => import("@/components/GcpProjectPanel").then((m) => m.GcpProjectPanel));
const OciIdentityPanel = lazyPanel(() => import("@/components/OciIdentityPanel").then((m) => m.OciIdentityPanel));
const OciKmsActionsPanel = lazyPanel(() => import("@/components/OciKmsActionsPanel").then((m) => m.OciKmsActionsPanel));
const SecretValuePanel = lazyPanel(() => import("@/components/SecretValuePanel").then((m) => m.SecretValuePanel));
const SqsMessagingPanel = lazyPanel(() => import("@/components/SqsMessagingPanel").then((m) => m.SqsMessagingPanel));
const StreamMessagesPanel = lazyPanel(() => import("@/components/StreamMessagesPanel").then((m) => m.StreamMessagesPanel));
const FirehoseRecordsPanel = lazyPanel(() => import("@/components/FirehoseRecordsPanel").then((m) => m.FirehoseRecordsPanel));
const LogsQueryPanel = lazyPanel(() => import("@/components/LogsQueryPanel").then((m) => m.LogsQueryPanel));
const SageMakerDashboardPanel = lazyPanel(() => import("@/components/SageMakerDashboardPanel").then((m) => m.SageMakerDashboardPanel));

interface DynamicResourceViewProps {
  cloud: CloudProvider;
  service: CloudServiceType;
  serviceAvailability?: CloudAvailability;
  /** Server-supplied explanation, shown instead of generic coming-soon copy. */
  serviceReason?: string;
  /**
   * The name the nav and the page heading give the service, so the inspector names it the same way.
   * Until the catalog loads the inspector falls back to the schema's product name, which reads better
   * than the route id the heading shows meanwhile.
   */
  serviceDisplayName?: string;
  /** The service's resources belong to no region, so an empty list names none. */
  serviceGlobal?: boolean;
  cloudStatus?: CloudStatus;
  statusLoading?: boolean;
  onOpenInfo: () => void;
  /** A resource another page linked to: selected once it appears in the list. */
  requestedResourceId?: string;
  /** Called once the requested resource has been selected. */
  onRequestedResourceShown?: () => void;
}

export function DynamicResourceView({
  cloud,
  service,
  serviceAvailability = "coming_soon",
  serviceReason,
  serviceDisplayName,
  serviceGlobal = false,
  cloudStatus,
  statusLoading = false,
  onOpenInfo,
  requestedResourceId,
  onRequestedResourceShown,
}: DynamicResourceViewProps) {
  const qc = useQueryClient();
  const accountId = useAccountId();
  const region = useRegion();
  const [search, setSearch] = useState("");
  const [chosenFilters, setChosenFilters] = useState<Record<string, string>>({});
  const [databaseTab, setDatabaseTab] = useState<"instances" | "snapshots">("instances");
  const [logsTab, setLogsTab] = useState<"groups" | "insights">("groups");
  const [selection, setSelection] = useState<
    { accountId: string; region: string | null; resource: CloudResource } | undefined
  >();
  const selected =
    selection?.accountId === accountId && selection.region === region ? selection.resource : undefined;
  const selectResource = (resource: CloudResource | undefined) => {
    setSelection(resource ? { accountId, region, resource } : undefined);
  };
  const [selectedObject, setSelectedObject] = useState<
    StorageObject | undefined
  >();
  const [createOpen, setCreateOpen] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [selectedItems, setSelectedItems] = useState<CloudResource[]>([]);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  // Kept with the account, region, cloud and service it was for, like the
  // single-delete refusal below.
  const [bulkDeleteError, setBulkDeleteError] = useState<
    { accountId: string; region: string | null; cloud: CloudProvider; service: CloudServiceType; message: string } | null
  >(null);
  // A refused single delete, kept with the account, cloud and service it was for:
  // the view is reused across services, so an account check alone would show the
  // banner on whichever page the user navigated to next.
  const [deleteError, setDeleteError] = useState<
    { accountId: string; region: string | null; cloud: CloudProvider; service: CloudServiceType; resourceId: string; message: string } | null
  >(null);
  // The bucket the open Empty bucket dialog was opened for, captured at that moment.
  const [emptyConfirm, setEmptyConfirm] = useState<StorageTarget | null>(null);

  const handleDatabaseTabChange = (tab: "instances" | "snapshots") => {
    setDatabaseTab(tab);
    if (tab === "snapshots") {
      setSearch("");
    }
  };

  const changeFilter = (name: string, value: string) => {
    setChosenFilters((current) => ({ ...current, [name]: value }));
    selectResource(undefined);
    setSelectedItems([]);
  };

  const handleLogsTabChange = (tab: "groups" | "insights") => {
    setLogsTab(tab);
    if (tab === "insights") {
      setSearch("");
    }
  };

  const schemaQuery = useQuery({
    queryKey: ["cloud-schema", cloud, service],
    queryFn: ({ signal }) => getServiceSchema(cloud, service, signal),
  });

  // Every select or text filter a schema declares is painted and sent to the list
  // call; a schema that declares none lists exactly as before. A `state` select
  // set to `deleted` (Key Vault soft-deleted secrets) also switches to the
  // read-only deleted view.
  const declaredFilters = useMemo(() => listFiltersOf(schemaQuery.data?.filters), [schemaQuery.data]);
  const listFilters = useMemo(
    () => activeListFilters(declaredFilters, chosenFilters),
    [declaredFilters, chosenFilters],
  );
  const viewingDeleted = declaredFilters.some(
    (filter) =>
      filter.name === "state" &&
      filter.type === "select" &&
      filterValueOf(filter, chosenFilters) === "deleted",
  );

  useEffect(() => {
    setChosenFilters({});
  }, [accountId, region, cloud, service]);

  const resourcesKey = useMemo(
    () => [...cloudQueryKeys.explorer(cloud, service, accountId, region), search, listFilters ?? {}],
    [accountId, region, cloud, service, search, listFilters],
  );

  const resourcesQuery = useQuery({
    queryKey: resourcesKey,
    queryFn: ({ signal }) => listCloudResources(cloud, service, search, signal, listFilters),
    enabled:
      schemaQuery.isSuccess &&
      serviceAvailability === "available" &&
      cloudStatus?.runtime === "reachable",
  });
  // The options of a field that names another resource come from the resources the
  // service holds, not from the rows the table shows: the table's rows are the ones
  // the search box and the facet narrowed, and a field that names a key must still
  // offer the keys when the table is showing the aliases.
  const optionRowsQuery = useQuery({
    // Under the list's key, so every change that refreshes the table also
    // refreshes the choices: a key made or deleted is one or the other.
    queryKey: [...cloudQueryKeys.explorer(cloud, service, accountId, region), "options"],
    queryFn: ({ signal }) => listCloudResources(cloud, service, undefined, signal),
    enabled:
      schemaQuery.isSuccess &&
      serviceAvailability === "available" &&
      cloudStatus?.runtime === "reachable" &&
      // The account's own list is read for a service whose schema names
      // another resource, and for a service whose schema publishes the
      // pairings a panel offers the choices of: both are the schema's rules,
      // not this view's. The two are one condition, so neither of them reads
      // the account's list while the runtime is unreachable.
      (namesAnotherResource(schemaQuery.data) || schemaPublishesPairings(schemaQuery.data)),
  });
  // The choices of a field that names another resource come from a request of
  // their own, and a failed one leaves the field empty: an account with no keys
  // and a request that failed look the same to the caller. The failure is said
  // so, and the request can be made again.
  const optionsFailure = optionRowsQuery.isError
    ? `The options could not be loaded: ${errorMessage(optionRowsQuery.error)}`
    : undefined;

  const selectedForService =
    selected?.cloud === cloud && selected.service === service
      ? selected
      : undefined;
  const resourceDetailQuery = useQuery({
    queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, selectedForService?.id),
    queryFn: ({ signal }) =>
      getCloudResource(cloud, service, selectedForService!.id, signal),
    enabled:
      selectedForService !== undefined &&
      schemaQuery.data?.actions.includes("inspect") === true &&
      serviceAvailability === "available" &&
      cloudStatus?.runtime === "reachable",
  });
  const storageTarget: StorageTarget | undefined =
    service === "storage" && selectedForService
      ? { accountId, region, cloud, bucketId: selectedForService.id }
      : undefined;
  const storageTargetKey = storageTarget ? targetKey(storageTarget) : "";
  // Settlement callbacks compare against the target on screen now, not the one
  // their closure saw when the request was sent.
  const storageTargetKeyRef = useRef(storageTargetKey);
  useEffect(() => {
    storageTargetKeyRef.current = storageTargetKey;
  }, [storageTargetKey]);

  const emptyMut = useMutation({
    mutationFn: (target: StorageTarget) =>
      emptyStorageBucket(target, target.cloud, target.bucketId),
    // Earlier batches may have been deleted even when the call fails, so every
    // outcome refreshes the bucket it ran against.
    onSettled: (_result, _error, target) => {
      setEmptyConfirm(null);
      void qc.invalidateQueries({ queryKey: storageObjectsKey(target) });
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorerResource(target.cloud, "storage", target.accountId, target.region, target.bucketId),
      });
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(target.cloud, "storage", target.accountId, target.region),
      });
    },
    onSuccess: (result, target) => {
      if (storageTargetKeyRef.current !== targetKey(target)) return;
      setSelectedObject(undefined);
      // A "not empty" refusal for this bucket no longer holds.
      setDeleteError((refusal) =>
        refusal?.accountId === target.accountId && refusal.region === target.region && refusal.resourceId === target.bucketId
          ? null
          : refusal,
      );
      setSuccessToast(
        `Emptied ${target.bucketId}: permanently deleted ${result.deleted} object version(s) and delete marker(s).`,
      );
    },
  });
  const emptyingKey =
    emptyMut.isPending && emptyMut.variables ? targetKey(emptyMut.variables) : undefined;
  // An upload, delete, copy or move already sent to this bucket could land
  // after Empty bucket's final check, so Empty bucket waits for it to settle.
  const objectWritesPending =
    useIsMutating({
      mutationKey: storageObjectWriteKey,
      predicate: (mutation) =>
        storageTarget !== undefined && writeLandsIn(mutation.state.variables, storageTarget),
    }) > 0;

  const isAwsSageMaker = cloud === "aws" && service === "sagemaker";
  const isOciIdentity = cloud === "oci" && service === "identity";
  const isGcpProjects = cloud === "gcp" && service === "organizations";
  // The adapter marks a resource its delete refuses; a bucket being emptied waits for that to finish.
  const canDeleteResource = viewingDeleted
    ? () => false
    : (resource: CloudResource) =>
        resource.unavailableActions?.delete === undefined &&
        (emptyingKey === undefined || targetKey({ accountId, region, cloud, bucketId: resource.id }) !== emptyingKey);
  const sagemakerDashboardResourcesQuery = useQuery({
    queryKey: ["sagemaker-dashboard-resources", accountId, region, cloud, service],
    queryFn: ({ signal }) => listCloudResources(cloud, service, "", signal),
    enabled:
      isAwsSageMaker &&
      schemaQuery.isSuccess &&
      serviceAvailability === "available" &&
      cloudStatus?.runtime === "reachable",
  });

  // Automatically reconcile selected items when resources query data changes
  useEffect(() => {
    setSelectedItems((prev) => {
      if (prev.length === 0) return prev;
      const currentIds = new Set((resourcesQuery.data || []).map((r) => r.id));
      const next = prev.filter((item) => currentIds.has(item.id));
      return next.length === prev.length ? prev : next;
    });
  }, [resourcesQuery.data]);

  const selectMultiple = (select?: CloudResource | boolean) => {
    const currentResources = (resourcesQuery.data || []).filter(
      (r) => canDeleteResource?.(r) ?? true,
    );
    if (typeof select === "boolean" || select === undefined) {
      const isAllCurrentlySelected =
        currentResources.length > 0 &&
        currentResources.every((r) =>
          selectedItems.some((item) => item.id === r.id),
        );
      const shouldSelectAll =
        typeof select === "boolean" ? select : !isAllCurrentlySelected;

      if (shouldSelectAll) {
        setSelectedItems(currentResources);
      } else {
        setSelectedItems([]);
      }
    } else {
      setSelectedItems((prev) => {
        const exists = prev.some((item) => item.id === select.id);
        return exists
          ? prev.filter((item) => item.id !== select.id)
          : [...prev, select];
      });
    }
  };

  const createMut = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      createCloudResource(cloud, service, values),
    onSuccess: (resource) => {
      selectResource(resource);
      setCreateOpen(false);
      // The resource was made, but the name it was to be known by could not be,
      // so the operator is told rather than left to look for a name that is
      // not there.
      if (namesUnavailableOf(resource)) {
        setWarningToast({
          accountId,
          region,
          cloud,
          service,
          message:
            "The key was made, but the name it was to be known by could not be made, so it is known by its identity.",
        });
      }
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region),
      });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (resource: CloudResource) =>
      deleteCloudResource(cloud, service, resource.id),
    onMutate: () => {
      setDeleteError(null);
      // Captured now: navigation while the request is in flight must not
      // re-home the banner to the page the user landed on.
      return { accountId, region, cloud, service };
    },
    onError: (error, resource, context) => {
      if (!context) return;
      setDeleteError({
        accountId: context.accountId,
        region: context.region,
        cloud: context.cloud,
        service: context.service,
        resourceId: resource.id,
        message: `Could not delete ${displayNameOf(resource)}: ${errorMessage(error)}`,
      });
    },
    onSuccess: (_, resource, context) => {
      if (selected?.id === resource.id) selectResource(undefined);
      setSelectedItems((prev) => prev.filter((item) => item.id !== resource.id));
      // The account and region the delete was made in, not the ones the user is
      // in by now: a switch while the request was in flight must not leave the
      // account and region that were written to stale.
      const deletedIn = context ?? { accountId, region };
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, service, deletedIn.accountId, deletedIn.region),
      });
    },
  });

  const deleteMultipleMut = useMutation({
    mutationFn: async (items: CloudResource[]) => {
      // Later waves start after the user may have switched account or region, so
      // every request carries the account and region the deletion was confirmed in.
      const confirmedAccountId = accountId;
      const confirmedRegion = region;
      const succeededIds = new Set<string>();
      const failedItems: { id: string; error: unknown }[] = [];

      for (const wave of deleteWaves(items)) {
        const results = await Promise.allSettled(
          wave.map(async (item) => {
            await deleteCloudResource(cloud, service, item.id, undefined, {
              accountId: confirmedAccountId,
              region: confirmedRegion,
            });
            return item.id;
          }),
        );
        results.forEach((res, index) => {
          if (res.status === "fulfilled") {
            succeededIds.add(res.value);
          } else {
            failedItems.push({ id: wave[index].id, error: res.reason });
          }
        });
      }

      return { succeededIds, failedItems };
    },
    onSettled: (_data, _error, _items, context) => {
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, service, context?.accountId ?? accountId, context ? context.region : region),
      });
    },
    onMutate: () => ({ accountId, region, cloud, service }),
    onSuccess: ({ succeededIds, failedItems }, _items, context) => {
      setDeleteConfirm(false);
      setSelectedItems((prev) =>
        prev.filter((item) => !succeededIds.has(item.id)),
      );
      if (selected && succeededIds.has(selected.id)) {
        selectResource(undefined);
      }

      if (failedItems.length > 0) {
        // A bucket refusing deletion usually still holds versions, so each
        // refused bucket is named with its reason (and its Empty bucket hint).
        const reasons =
          service === "storage"
            ? failedItems.map(({ id, error }) => `\n${id}: ${errorMessage(error)}`).join("")
            : "";
        setBulkDeleteError({
          accountId: context.accountId,
          region: context.region,
          cloud: context.cloud,
          service: context.service,
          message: `Failed to delete ${failedItems.length} of ${
            succeededIds.size + failedItems.length
          } selected resource(s).${reasons}`,
        });
      } else {
        setBulkDeleteError(null);
        setSuccessToast(
          `Successfully deleted ${succeededIds.size} resource(s).`,
        );
      }
    },
  });

  const clearInboxMut = useMutation({
    mutationFn: () => clearEmailInbox(cloud),
    onSuccess: () => {
      selectResource(undefined);
      setClearConfirm(false);
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region),
      });
    },
  });

  const [editingResource, setEditingResource] = useState<CloudResource | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  // The warning belongs to the account, the region and the service it was
  // raised for: the view is reused across services, so a message that was not
  // scoped would be shown on whichever page the user navigated to next.
  const [warningToast, setWarningToast] = useState<{
    accountId: string;
    region: string | null;
    cloud: string;
    service: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (successToast) {
      const timer = setTimeout(() => setSuccessToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [successToast]);

  useEffect(() => {
    if (warningToast) {
      const timer = setTimeout(() => setWarningToast(null), 8000);
      return () => clearTimeout(timer);
    }
  }, [warningToast]);

  // The warning is shown for the account, the region and the service it was
  // raised for, and for no other.
  const warning =
    warningToast &&
    warningToast.accountId === accountId &&
    warningToast.region === region &&
    warningToast.cloud === cloud &&
    warningToast.service === service
      ? warningToast.message
      : null;

  const updateMut = useMutation({
    mutationFn: ({ id, values }: { id: string; values: Record<string, unknown> }) =>
      updateCloudResource(cloud, service, id, values),
    onSuccess: (updatedResource) => {
      setEditingResource(null);
      setUpdateError(null);
      selectResource(updatedResource);
      setSuccessToast(`Successfully updated ${displayNameOf(updatedResource)}`);
      void qc.invalidateQueries({
        queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region),
      });
      qc.setQueryData(cloudQueryKeys.explorerResource(cloud, service, accountId, region, updatedResource.id), updatedResource);
      qc.setQueriesData<CloudResource[]>({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)}, rows => rows?.map(row => row.id === updatedResource.id ? updatedResource : row));
    },
    onError: (err) => {
      setUpdateError(err instanceof Error ? err.message : "Failed to update resource");
    },
  });

  const initialEditValues = useMemo(() => {
    if (!editingResource || !schemaQuery.data?.updateFields) return {};
    const vals: Record<string, unknown> = {};
    for (const field of schemaQuery.data.updateFields) {
      const path = field.valuePath ?? field.name;
      const currentVal = getPath(editingResource, path);
      if (currentVal !== undefined && currentVal !== null) {
        vals[field.name] = currentVal;
      }
    }
    return vals;
  }, [editingResource, schemaQuery.data?.updateFields]);

  function handleEditSubmit(values: Record<string, unknown>) {
    if (!editingResource || !schemaQuery.data?.updateFields) return;
    setUpdateError(null);

    const diff: Record<string, unknown> = {};
    for (const field of schemaQuery.data.updateFields) {
      const rawVal = values[field.name];
      const initialVal = initialEditValues[field.name];

      if (rawVal === undefined) continue;

      if (typeof rawVal === "string") {
        const trimmed = rawVal.trim();
        if (!trimmed && !field.required) {
          continue;
        }
        const initialStr =
          initialVal !== undefined && initialVal !== null ? String(initialVal).trim() : "";
        if (trimmed !== initialStr) {
          diff[field.name] = trimmed;
        }
      } else if (rawVal !== initialVal) {
        diff[field.name] = rawVal;
      }
    }

    if (Object.keys(diff).length === 0) {
      setUpdateError("No fields changed.");
      return;
    }

    updateMut.mutate({ id: editingResource.id, values: diff });
  }

  useEffect(() => {
    setSelection(undefined);
    setSelectedObject(undefined);
    setCreateOpen(false);
    setClearConfirm(false);
    setDeleteConfirm(false);
    setBulkDeleteError(null);
    setDeleteError(null);
    setEditingResource(null);
    setUpdateError(null);
    setSearch("");
    setDatabaseTab("instances");
    setSelectedItems([]);
  }, [accountId, region, cloud, service]);

  // A link from another page (a function's logs, say) names the resource to open.
  // Declared after the reset above: effects run in order, so a list already cached
  // for the new service is selected after the reset, not wiped by it.
  useEffect(() => {
    if (!requestedResourceId) return;
    const match = resourcesQuery.data?.find((r) => r.id === requestedResourceId);
    if (!match) return;
    selectResource(match);
    // A log group opens on the Log groups tab, wherever Logs Insights was left.
    if (cloud === "aws" && service === "logs") setLogsTab("groups");
    onRequestedResourceShown?.();
    // selectResource is recreated each render; the request is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedResourceId, resourcesQuery.data, cloud, service]);

  // A confirmation belongs to the bucket it was opened for. Once the selected
  // bucket, account or cloud changes it is stale, unless it is already running.
  useEffect(() => {
    if (emptyMut.isPending) return;
    setEmptyConfirm((open) =>
      open && targetKey(open) === storageTargetKey ? open : null,
    );
  }, [storageTargetKey, emptyMut.isPending]);

  useEffect(() => {
    if (selectedItems.length === 0 && deleteConfirm) {
      setDeleteConfirm(false);
    }
  }, [selectedItems.length, deleteConfirm]);

  useEffect(() => {
    setSelectedObject(undefined);
  }, [selected?.id]);

  const adapterAvailable = serviceAvailability === "available";

  if (schemaQuery.isLoading) {
    return (
      <div className="dynamic-resource-view">
        <TopbarServiceInfo onOpenInfo={onOpenInfo} />
        <div className="empty compact">
          <h2>Loading schema</h2>
        </div>
      </div>
    );
  }

  if (schemaQuery.isError || !schemaQuery.data) {
    return (
      <div className="dynamic-resource-view">
        <TopbarServiceInfo onOpenInfo={onOpenInfo} />
        <div className="cloud-coming-soon">
          <div>
            <p className="eyebrow">Coming soon</p>
            <h2>
              {cloud.toUpperCase()} {service}
            </h2>
            <p className="muted">
              The proxy already exposes this provider as a placeholder. No
              adapter is registered yet.
            </p>
          </div>
          <div className="coming-soon-grid">
            <StatusTile
              label="Cloud"
              value={cloud.toUpperCase()}
              state="placeholder"
            />
            <StatusTile label="Service" value={service} state="placeholder" />
            <StatusTile
              label="Adapter"
              value="Not registered"
              state="pending"
            />
            <StatusTile label="Runtime" value="Future" state="pending" />
          </div>
        </div>
      </div>
    );
  }

  const schema = schemaQuery.data;
  const resources = resourcesQuery.data ?? [];
  const canCreate = schema.actions.includes("create");
  const canDelete = schema.actions.includes("delete");
  const selectableResources = resources.filter(
    (r) => canDeleteResource?.(r) ?? true,
  );
  const isAllSelected =
    selectableResources.length > 0 &&
    selectableResources.every((r) => selectedItems.some((s) => s.id === r.id));
  const activeSelected = selectedForService;
  // The detail the console read for the selected resource, or nothing while it
  // is on its way or could not be read.
  const inspectedDetail =
    resourceDetailQuery.data?.id === activeSelected?.id ? resourceDetailQuery.data : undefined;
  const inspectedResource =
    !resourceDetailQuery.isFetching && inspectedDetail !== undefined
      ? inspectedDetail
      : activeSelected;
  const runtimeReachable = cloudStatus?.runtime === "reachable";
  const resourceCapabilityInputs =
    schema.capabilities?.resourceActions ?? schema.actions;
  const resourceCapabilities = withServiceAvailability(
    withRuntimeState(
      normalizeCapabilities(resourceCapabilityInputs),
      runtimeReachable,
    ),
    serviceAvailability,
  );
  const objectCapabilities = withServiceAvailability(
    withRuntimeState(
      normalizeCapabilities(schema.capabilities?.objectActions),
      runtimeReachable,
    ),
    serviceAvailability,
  );
  const createCapability = capabilityFor(resourceCapabilities, "create");
  const createResourceLabel = createCapability?.label ?? "Create resource";
  // A service can hold kinds of resource that do not take the same actions: an
  // alias carries no tags of its own, so the tag editor is the key's alone.
  // A partial inspect says what the inspector leaves out, so a withheld field
  // reads as a policy rather than a gap. The schema's own reason is used, not
  // the runtime or availability wording that replaces it on the action buttons.
  const inspectCapability = capabilityFor(normalizeCapabilities(resourceCapabilityInputs), "inspect");
  const inspectNotice =
    inspectCapability?.status === "partial" ? inspectCapability.reason : undefined;
  const updateTagsCapability = capabilityFor(resourceCapabilities, "updateTags");
  // A resource can refuse tags its service offers, as an AWS managed KMS key does.
  const canEditTags =
    capabilityEnabled(updateTagsCapability) &&
    capabilityAppliesToType(updateTagsCapability, inspectedResource?.type) &&
    inspectedResource?.unavailableActions?.updateTags === undefined;
  const databaseCapabilities = withServiceAvailability(
    withRuntimeState(
      normalizeCapabilities(schema.capabilities?.databaseActions),
      runtimeReachable,
    ),
    serviceAvailability,
  );
  const listSnapshotCapability = capabilityFor(
    databaseCapabilities,
    "listSnapshots",
  );
  const createSnapshotCapability = capabilityFor(
    databaseCapabilities,
    "createSnapshot",
  );
  const deleteSnapshotCapability = capabilityFor(
    databaseCapabilities,
    "deleteSnapshot",
  );
  const restoreSnapshotCapability = capabilityFor(
    databaseCapabilities,
    "restoreSnapshot",
  );
  const canUseRuntime = runtimeReachable && adapterAvailable;
  const canCreateResource =
    canUseRuntime && capabilityEnabled(createCapability);
  const emptyCapability =
    service === "storage" ? capabilityFor(resourceCapabilities, "emptyBucket") : undefined;
  const deletionPending = deleteMut.isPending || deleteMultipleMut.isPending;
  const canEmptyBucket =
    storageTarget !== undefined &&
    canUseRuntime &&
    capabilityEnabled(emptyCapability) &&
    !emptyMut.isPending &&
    !deletionPending &&
    !objectWritesPending;
  const showEmptyError =
    emptyMut.isError &&
    emptyMut.variables !== undefined &&
    targetKey(emptyMut.variables) === storageTargetKey;
  const isAwsDatabase = cloud === "aws" && service === "database";
  const showDatabaseSnapshots = isAwsDatabase && databaseTab === "snapshots";
  const isAwsLogs = cloud === "aws" && service === "logs";
  const showLogsInsights = isAwsLogs && logsTab === "insights";

  return (
    <div className="dynamic-resource-view">
      <TopbarServiceInfo onOpenInfo={onOpenInfo} />

      <div
        className={`resource-workbench${activeSelected && !showDatabaseSnapshots && !showLogsInsights ? " with-inspector" : ""}`}
      >
        <section className="resource-main">
          {isAwsDatabase && (
            <div className="drawer-tabs" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className={`drawer-tab ${databaseTab === "instances" ? "active" : ""}`}
                onClick={() => handleDatabaseTabChange("instances")}
              >
                Instances
              </button>
              <button
                type="button"
                className={`drawer-tab ${databaseTab === "snapshots" ? "active" : ""}`}
                onClick={() => handleDatabaseTabChange("snapshots")}
              >
                Snapshots
              </button>
            </div>
          )}

          {isAwsLogs && (
            <div className="drawer-tabs" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className={`drawer-tab ${logsTab === "groups" ? "active" : ""}`}
                onClick={() => handleLogsTabChange("groups")}
              >
                Log groups
              </button>
              <button
                type="button"
                className={`drawer-tab ${logsTab === "insights" ? "active" : ""}`}
                onClick={() => handleLogsTabChange("insights")}
              >
                Logs Insights
              </button>
            </div>
          )}

          {showDatabaseSnapshots ? (
            <DatabaseSnapshotsPanel
              cloud={cloud}
              instances={resources}
              listCapability={listSnapshotCapability}
              createCapability={createSnapshotCapability}
              deleteCapability={deleteSnapshotCapability}
              restoreCapability={restoreSnapshotCapability}
              runtimeReachable={canUseRuntime}
            />
          ) : (
            <>
            {isAwsSageMaker && (
              <SageMakerDashboardPanel
                resources={sagemakerDashboardResourcesQuery.data ?? []}
                isRefreshing={sagemakerDashboardResourcesQuery.isFetching || resourcesQuery.isFetching}
                updatedAt={sagemakerDashboardResourcesQuery.dataUpdatedAt}
                onRefresh={() => {
                  void sagemakerDashboardResourcesQuery.refetch()
                  void resourcesQuery.refetch()
                }}
              />
            )}
            <section className="table-panel" hidden={showLogsInsights}>
              <div className="input-row resource-table-bar">
                <div>
                  <p className="eyebrow">Resources</p>
                  <span className="muted">
                    {resources.length} {resources.length === 1 ? 'resource' : 'resources'}
                  </span>
                </div>
                <div className="resource-table-tools">
                  <div className="search-box">
                    <input aria-label="Filter resources"
                      className="input"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Filter resources"
                    />
                  </div>
                  {declaredFilters.map((filter) =>
                    filter.type === "select" ? (
                      <select
                        key={filter.name}
                        aria-label={filter.label}
                        className="input"
                        value={filterValueOf(filter, chosenFilters)}
                        onChange={(event) => changeFilter(filter.name, event.target.value)}
                      >
                        {filterOptions(filter).map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        key={filter.name}
                        aria-label={filter.label}
                        className="input"
                        value={filterValueOf(filter, chosenFilters)}
                        placeholder={filter.label}
                        onChange={(event) => changeFilter(filter.name, event.target.value)}
                      />
                    ),
                  )}
                  {service === "email" && (
                    clearConfirm ? (
                      <>
                        <button
                          className="button danger"
                          type="button"
                          disabled={!canUseRuntime || clearInboxMut.isPending}
                          onClick={() => clearInboxMut.mutate()}
                        >
                          <Trash2 size={14} />
                          {clearInboxMut.isPending ? "Clearing" : "Confirm clear"}
                        </button>
                        <button className="button" type="button" disabled={clearInboxMut.isPending} onClick={() => setClearConfirm(false)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        className="button"
                        type="button"
                        disabled={!canUseRuntime}
                        onClick={() => setClearConfirm(true)}
                      >
                        <Trash2 size={14} />
                        Clear inbox
                      </button>
                    )
                  )}
                  {canCreate && (
                    <button
                      className="button primary"
                      type="button"
                      disabled={!canCreateResource}
                      title={createCapability?.reason}
                      onClick={() => setCreateOpen((open) => !open)}
                    >
                      <Plus size={14} />
                      {createResourceLabel}
                      {createOpen ? (
                        <ChevronUp size={13} />
                      ) : (
                        <ChevronDown size={13} />
                      )}
                    </button>
                  )}
                  <button
                    className="button"
                    type="button"
                    disabled={
                      !canUseRuntime ||
                      resourcesQuery.isFetching ||
                      optionRowsQuery.isFetching ||
                      resourceDetailQuery.isFetching
                    }
                    onClick={() => {
                      void resourcesQuery.refetch();
                      if (optionRowsQuery.isEnabled) {
                        void optionRowsQuery.refetch();
                      }
                      if (
                        selectedForService !== undefined &&
                        schema.actions.includes("inspect")
                      ) {
                        void qc.resetQueries({
                          queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, selectedForService.id),
                          exact: true,
                        });
                      }
                    }}
                  >
                    <RefreshCw size={14} />
                    {resourcesQuery.isFetching ||
                    optionRowsQuery.isFetching ||
                    resourceDetailQuery.isFetching
                      ? "Loading"
                      : "Refresh"}
                  </button>
                  {emptyCapability && storageTarget && (
                    <button
                      className="button"
                      type="button"
                      disabled={!canEmptyBucket}
                      title={
                        objectWritesPending
                            ? "Waiting for object writes to this bucket to finish."
                            : emptyCapability.reason
                      }
                      onClick={() => {
                        if (storageTarget) setEmptyConfirm(storageTarget);
                      }}
                    >
                      <Trash2 size={14} />
                      {emptyMut.isPending ? "Emptying" : "Empty bucket"}
                    </button>
                  )}
                  {canDelete && !viewingDeleted && (
                    deleteConfirm ? (
                      <>
                        <span className="muted">Delete {bulkDeleteNames(selectedItems)}? {deleteWarning(selectedItems)}</span>
                        <button
                          className="button danger"
                          type="button"
                          disabled={!canUseRuntime || deleteMultipleMut.isPending || emptyMut.isPending}
                          onClick={() => deleteMultipleMut.mutate(selectedItems)}
                        >
                          <Trash2 size={14} />
                          {deleteMultipleMut.isPending
                            ? "Deleting..."
                            : `Delete ${selectedItems.length}`}
                        </button>
                        <button
                          className="button"
                          type="button"
                          disabled={deleteMultipleMut.isPending}
                          onClick={() => setDeleteConfirm(false)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      selectedItems.length > 0 && (
                        <button
                          className="button"
                          type="button"
                          disabled={
                            !canUseRuntime ||
                            resourcesQuery.isFetching ||
                            deleteMultipleMut.isPending ||
                            emptyMut.isPending
                          }
                          onClick={() => setDeleteConfirm(true)}
                        >
                          <Trash2 size={14} />
                          {`Delete Selected (${selectedItems.length})`}
                        </button>
                      )
                    )
                  )}
                </div>
              </div>
              {service === "email" && clearInboxMut.isError && (
                <p className="error-text compact-text" style={{ margin: "0 12px 10px" }}>
                  {clearInboxMut.error instanceof Error
                    ? clearInboxMut.error.message
                    : "Unable to clear the inbox."}
                </p>
              )}
              {bulkDeleteError?.accountId === accountId && bulkDeleteError.region === region &&
                bulkDeleteError.cloud === cloud &&
                bulkDeleteError.service === service && (
                <p className="error-text compact-text" style={{ margin: "0 12px 10px", whiteSpace: "pre-line" }}>
                  {bulkDeleteError.message}
                </p>
              )}
              {deleteError?.accountId === accountId && deleteError.region === region &&
                deleteError.cloud === cloud &&
                deleteError.service === service && (
                <p className="error-text compact-text" style={{ margin: "0 12px 10px" }}>
                  {deleteError.message}
                </p>
              )}
              {showEmptyError && (
                <p className="error-text compact-text" style={{ margin: "0 12px 10px", whiteSpace: "pre-line" }}>
                  Empty bucket did not finish for {emptyMut.variables?.bucketId}. The bucket was kept;
                  any versions deleted before the failure are gone. {errorMessage(emptyMut.error)}
                </p>
              )}
              {canCreate && createOpen && (
                <div className="resource-create-inline">
                  {/*
                 * AWS only. LaunchInstanceForm is an EC2 form: it asks for an AMI id,
                 * populates its dropdowns from the legacy /api/ec2 routes, and submits
                 * imageId/instanceType. On any other cloud that is the wrong form
                 * entirely — the Azure adapter rejects it with "resourceGroup is
                 * required". Every other cloud falls through to DynamicFormRenderer,
                 * which builds the right form from the adapter's own schema.
                 */}
                  {service === "compute" && cloud === "aws" ? (
                    <LaunchInstanceForm
                      cloud={cloud}
                      selectedResource={activeSelected}
                      onSuccess={(resource) => {
                        selectResource(resource);
                        setCreateOpen(false);
                      }}
                      onCancel={() => setCreateOpen(false)}
                    />
                  ) : service === "database" && cloud === "aws" ? (
                    <CreateRdsInstanceForm
                      cloud={cloud}
                      onSuccess={(resource) => {
                        selectResource(resource);
                        setCreateOpen(false);
                      }}
                      onCancel={() => setCreateOpen(false)}
                    />
                  ) : (
                    <DynamicFormRenderer
                      key={`${cloud}:${service}:create`}
                      schema={schema}
                      fields={schema.fields.map((field) =>
                        optionsFromRows(field, optionRowsQuery.data),
                      )}
                      isSubmitting={createMut.isPending}
                      submitLabel={createResourceLabel}
                      pendingLabel="Creating"
                      submitError={
                        createMut.error instanceof Error
                          ? createMut.error.message
                          : null
                      }
                      optionsError={optionsFailure}
                      onRetryOptions={optionsFailure ? () => void optionRowsQuery.refetch() : undefined}
                      onCancel={() => setCreateOpen(false)}
                      onSubmit={(values) => createMut.mutate(values)}
                    />
                  )}
                </div>
              )}
              {renderResourceSurface({
                schema,
                resources,
                selectedId: activeSelected?.id,
                deletingId: deleteMut.isPending ? deleteMut.variables?.id : undefined,
                cloudStatus,
                listRegion:
                  // Only a region the user picked: the console default needs no
                  // explaining, and the status answer can still be the last region's.
                  cloud === "aws" && region !== null && !serviceGlobal
                    ? region
                    : undefined,
                filtered: search.trim() !== "" || Object.values(chosenFilters).some((value) => value.trim() !== ""),
                statusLoading,
                serviceAvailability,
                serviceReason,
                resourcesLoading: resourcesQuery.isLoading,
                resourcesError: resourcesQuery.error,
                isRetrying: resourcesQuery.isFetching,
                onSelect: selectResource,
                onEdit:
                  !viewingDeleted &&
                    schema.updateFields &&
                    schema.updateFields.length > 0 &&
                    schema.actions.includes("update")
                    ? (resource) => {
                      setEditingResource(resource);
                      setUpdateError(null);
                    }
                    : undefined,
                onDelete: (resource) => deleteMut.mutate(resource),
                canDeleteResource,
                onRetry: () => resourcesQuery.refetch(),
                isDeleteMulti: canDelete && !viewingDeleted,
                selectedItems,
                onToggleSelect: (resource) => selectMultiple(resource),
                onToggleSelectAll: () => selectMultiple(!isAllSelected),
                isAllSelected,
              })}
            </section>
            </>
          )}
          {isAwsLogs && (
            <div hidden={!showLogsInsights}>
              <LogsQueryPanel cloud={cloud} allLogGroups={resources} runtimeReachable={canUseRuntime} />
            </div>
          )}
        </section>
        {activeSelected && !showDatabaseSnapshots && !showLogsInsights && (
          <ResourceInspector
            resource={inspectedResource}
            object={selectedObject}
            cloud={cloud}
            runtimeReachable={canUseRuntime}
            serviceName={serviceDisplayName ?? schema.displayName}
            canEditTags={canEditTags}
            canUpdateResource={capabilityEnabled(capabilityFor(normalizeCapabilities(resourceCapabilityInputs), "update"))}
            inspectNotice={inspectNotice}
          />
        )}
      </div>
      {service === "storage" && (
        <StorageObjectBrowser
          cloud={cloud}
          resource={selected}
          capabilities={objectCapabilities}
          runtimeReachable={canUseRuntime}
          selectedObjectKey={selectedObject?.key}
          onSelectObject={setSelectedObject}
          writesBlocked={emptyingKey !== undefined && emptyingKey === storageTargetKey}
        />
      )}
      {service === "storage" && cloud === "oci" && (
        <OciParPanel resource={selected} runtimeReachable={canUseRuntime} />
      )}
      {service === "containers" && cloud === "oci" && (
        <OciContainerLogsPanel resource={activeSelected} runtimeReachable={canUseRuntime} />
      )}
      {service === "webapps" && cloud === "azure" && (
        <AzureWebAppPanel
          resource={inspectedDetail}
          selected={activeSelected}
          detailError={resourceDetailQuery.error as Error | null}
        />
      )}
      {service === "registry" && cloud === "oci" && (
        <OciRegistryImagesPanel
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
          onChanged={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
          }}
        />
      )}
      {service === "events" && cloud === "azure" && (
        <EventGridSubscriptionsPanel resource={activeSelected} runtimeReachable={canUseRuntime} />
      )}
      {service === "governance" && cloud === "oci" && (
        <OciGovernancePanel resource={activeSelected} runtimeReachable={canUseRuntime} />
      )}
      {service === "compute" && (
        <ComputePanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={runtimeReachable}
          onChanged={(change) => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, change.accountId, change.region)});
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, change.accountId, change.region)});
            if (change.removed) {
              setSelection((current) =>
                current?.accountId === change.accountId && current.region === change.region &&
                current.resource.id === change.resourceId
                  ? undefined
                  : current,
              );
            }
          }}
        />
      )}
      {((service === "compute" && cloud !== "aws") || (service === "containers" && cloud === "oci") || (service === "pipes" && cloud === "aws")) && (
        <ComputePowerPanel
          resource={inspectedResource}
          capabilities={resourceCapabilities}
          onChanged={() => {
            const refresh = () => {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
              if (activeSelected) {
                void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
              }
            };
            refresh();
            // Container instances answer a power action before Docker has finished, so the first read
            // still says UPDATING; read again shortly after so the state and the buttons settle.
            if (service === "containers") POWER_SETTLE_REFRESH_MS.forEach((delay) => window.setTimeout(refresh, delay));
          }}
        />
      )}
      {service === "networking" && (
        <NetworkingPanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={runtimeReachable}
        />
      )}
      {service === "serverless" && (
        <ServerlessInvokePanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
        />
      )}
      {service === "paymentcryptography" && isPaymentKey(activeSelected) && (
        // The certificate of a payment key, whether the key may be used, the
        // policy that lets another account use it, the Regions it is
        // replicated to and the material it leaves under are part of the key's
        // detail, and the table's row carries none of them, so the panel shows
        // the detail and never the row: it would speak about a key it has not
        // read. A detail that was never read leaves them unknown, and the panel
        // says so rather than staying silent. A later refetch that failed keeps
        // the detail that was read, so the flag is scoped to a key that has
        // never been read at all.
        <PaymentCryptographyPanel
          key={activeSelected.id}
          cloud={cloud}
          resource={inspectedDetail}
          keyUnreadable={resourceDetailQuery.isError && inspectedDetail === undefined}
          accountResources={optionRowsQuery.data}
          accountResourcesLoading={optionRowsQuery.isLoading}
          accountResourcesError={optionRowsQuery.isError}
          schema={schema}
          runtimeReachable={canUseRuntime}
          capabilities={resourceCapabilities}
        />
      )}
      {service === "configuration" && cloud === "aws" && (
        <AppConfigPanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
        />
      )}
      {service === "kms" && !(cloud === "oci" && inspectedResource?.metadata.keyUsage === "SIGN_VERIFY") && (
        <KmsCryptoPanel
          cloud={cloud}
          resource={inspectedResource}
          runtimeReachable={canUseRuntime}
        />
      )}
      {isGcpProjects && (
        <GcpProjectPanel
          resource={inspectedResource}
          runtimeReachable={canUseRuntime}
          onRecovered={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
            selectResource(undefined);
          }}
        />
      )}
      {isOciIdentity && (
        <OciIdentityPanel
          resource={inspectedResource}
          runtimeReachable={canUseRuntime}
          onRecovered={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
            selectResource(undefined);
          }}
        />
      )}
      {service === "kms" && cloud === "oci" && (
        <OciKmsActionsPanel
          resource={inspectedResource}
          runtimeReachable={canUseRuntime}
          onChanged={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
          }}
        />
      )}
      {(service === "secrets" || service === "kms" || service === "certificates") && cloud === "azure" && (
        <AzureKeyVaultPanel
          resource={inspectedResource}
          runtimeReachable={canUseRuntime}
          onChanged={(change) => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
            if (change === "removed") selectResource(undefined);
          }}
        />
      )}
      {activeSelected && capabilityFor(resourceCapabilities, "revealValue") !== undefined && (
        <SecretValuePanel
          // Keyed by the secret, so another selection starts hidden with no value held.
          key={`${cloud}:${activeSelected.id}`}
          cloud={cloud}
          resource={inspectedResource ?? activeSelected}
          runtimeReachable={canUseRuntime}
          canSet={capabilityFor(resourceCapabilities, "setValue") !== undefined}
          onChanged={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
          }}
        />
      )}
      {service === "tasks" && activeSelected && (
        <TaskQueuePanel
          key={`${cloud}:${activeSelected.id}`}
          cloud={cloud}
          service={service}
          resource={activeSelected}
          capability={capabilityFor(resourceCapabilities, "purgeQueue")}
          runtimeReachable={canUseRuntime}
          onPurged={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
          }}
        />
      )}
      {capabilityFor(resourceCapabilities, "sendMessage") !== undefined && (
        <SqsMessagingPanel
          cloud={cloud}
          service={service}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
          canPurge={capabilityFor(resourceCapabilities, "purgeQueue") !== undefined}
          onMessagesChanged={() => {
            void qc.invalidateQueries({queryKey: cloudQueryKeys.explorer(cloud, service, accountId, region)});
            if (activeSelected) {
              void qc.invalidateQueries({queryKey: cloudQueryKeys.explorerResource(cloud, service, accountId, region, activeSelected.id)});
            }
          }}
        />
      )}
      {service === "streams" && cloud === "oci" && (
        <StreamMessagesPanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
        />
      )}
      {service === "firehose" && cloud === "aws" && (
        <FirehoseRecordsPanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
        />
      )}
      {service === "workflows" && cloud === "aws" && (
        <WorkflowExecutionsPanel
          cloud={cloud}
          resource={activeSelected}
          runtimeReachable={canUseRuntime}
        />
      )}
      {editingResource && schema.updateFields && (
        <ModalOverlay
          onClose={() => {
            if (!updateMut.isPending) setEditingResource(null);
          }}
        >
          <div
            className="create-table-modal"
            style={{ width: 520, maxWidth: "90vw" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="modal-header"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <h2 style={{ margin: 0 }}>
                Edit {schema.displayName}: {displayNameOf(editingResource)}
              </h2>
              <button
                className="icon-btn"
                type="button"
                disabled={updateMut.isPending}
                onClick={() => setEditingResource(null)}
              >
                <X size={14} />
              </button>
            </div>
            <DynamicFormRenderer
              key={editingResource.id}
              schema={schema}
              fields={schema.updateFields}
              initialValues={initialEditValues}
              isSubmitting={updateMut.isPending}
              submitLabel="Save changes"
              pendingLabel="Saving"
              submitError={updateError}
              onCancel={() => setEditingResource(null)}
              onSubmit={handleEditSubmit}
            />
          </div>
        </ModalOverlay>
      )}
      {emptyConfirm && (
        <ModalOverlay
          onClose={() => {
            if (!emptyMut.isPending) setEmptyConfirm(null);
          }}
        >
          <div
            className="create-table-modal"
            style={{ width: 480, maxWidth: "90vw" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Empty bucket {emptyConfirm.bucketId}?</h2>
            </div>
            <p>
              This permanently deletes every object, every object version and
              every delete marker in <strong>{emptyConfirm.bucketId}</strong>{" "}
              (account {emptyConfirm.accountId}). It cannot be undone. The
              bucket itself is kept; delete it separately afterwards.
            </p>
            {emptyMut.isPending && (
              <p className="muted">
                Emptying. Closing the page does not stop deletions already sent.
              </p>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button
                className="button"
                type="button"
                disabled={emptyMut.isPending}
                onClick={() => setEmptyConfirm(null)}
              >
                Cancel
              </button>
              <button
                className="button danger"
                type="button"
                disabled={emptyMut.isPending || objectWritesPending}
                onClick={() => {
                  if (targetKey(emptyConfirm) !== storageTargetKey) {
                    setEmptyConfirm(null);
                    return;
                  }
                  emptyMut.mutate(emptyConfirm);
                }}
              >
                <Trash2 size={14} />
                {emptyMut.isPending ? "Emptying" : "Empty bucket"}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}
      {successToast && (
        <div
          role="status"
          style={{
            position: "fixed",
            bottom: 24,
            right: 24,
            background: "var(--accent)",
            color: "var(--on-accent)",
            padding: "10px 18px",
            borderRadius: 6,
            boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
            zIndex: 1000,
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {successToast}
        </div>
      )}
      {warning && (
        <div
          role="alert"
          style={{
            position: "fixed",
            bottom: successToast ? 84 : 24,
            right: 24,
            background: "var(--status-warn-tint)",
            color: "var(--status-warn)",
            border: "1px solid var(--status-warn)",
            padding: "10px 18px",
            borderRadius: 6,
            boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
            zIndex: 1000,
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {warning}
        </div>
      )}
    </div>
  );
}

/**
 * Whether a schema has a field that names another resource.
 *
 * <p>Such a field needs the resources the service holds, which the table's rows
 * are not: they are the rows the search box and the facet narrowed.
 */
function namesAnotherResource(schema: ServiceSchema | undefined): boolean {
  return Boolean(schema?.fields?.some((field) => field.optionsFrom));
}

/**
 * Whether the schema publishes the pairings a panel offers the choices of.
 *
 * <p>This is the schema's own rule, and it is not the same as the panel's:
 * the panel asks whether the service published a rule it can read, and this
 * asks whether there is anything there at all.
 */
function schemaPublishesPairings(schema: ServiceSchema | undefined): boolean {
  return Boolean(schema?.pairings && schema.pairings.length > 0);
}

/**
 * The message of an error, for the console to show.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function TopbarServiceInfo({ onOpenInfo }: { onOpenInfo: () => void }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setSlot(document.getElementById("topbar-status"));
  }, []);
  if (!slot) return null;
  return createPortal(
    <button
      className="icon-btn"
      type="button"
      onClick={onOpenInfo}
      title="Service information"
    >
      <Info size={14} />
    </button>,
    slot,
  );
}

function StatusTile({
  label,
  value,
  state,
}: {
  label: string;
  value: string;
  state: "placeholder" | "pending";
}) {
  return (
    <div className={`status-tile ${state}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function renderResourceSurface({
  schema,
  resources,
  selectedId,
  deletingId,
  cloudStatus,
  listRegion,
  filtered,
  statusLoading,
  serviceAvailability,
  serviceReason,
  resourcesLoading,
  resourcesError,
  isRetrying,
  onSelect,
  onEdit,
  onDelete,
  canDeleteResource,
  onRetry,
  isDeleteMulti,
  selectedItems,
  onToggleSelect,
  onToggleSelectAll,
  isAllSelected,
}: {
  schema: ServiceSchema;
  resources: CloudResource[];
  selectedId?: string;
  deletingId?: string;
  cloudStatus?: CloudStatus;
  listRegion?: string;
  filtered: boolean;
  statusLoading: boolean;
  serviceAvailability: CloudAvailability;
  serviceReason?: string;
  resourcesLoading: boolean;
  resourcesError: unknown;
  isRetrying: boolean;
  onSelect: (resource: CloudResource) => void;
  onEdit?: (resource: CloudResource) => void;
  onDelete: (resource: CloudResource) => void;
  canDeleteResource?: (resource: CloudResource) => boolean;
  onRetry?: () => void;
  isDeleteMulti?: boolean;
  selectedItems?: CloudResource[];
  onToggleSelect?: (resource: CloudResource) => void;
  onToggleSelectAll?: () => void;
  isAllSelected?: boolean;
}) {
  if (statusLoading) {
    return (
      <RuntimeNotice
        title="Loading service"
        detail="Waiting for the proxy to describe this service and confirm its runtime."
        state="pending"
      />
    );
  }
  if (serviceAvailability !== "available") {
    return (
      <RuntimeNotice
        title="Adapter coming soon"
        detail={
          serviceReason ??
          `${schema.displayName} is not available in this console yet.`
        }
        state="pending"
      />
    );
  }
  if (cloudStatus?.runtime === "unavailable") {
    return (
      <RuntimeNotice
        title="Runtime unavailable"
        detail={`${cloudStatus.endpoint ?? "Runtime endpoint"} is not reachable. Start the selected runtime before loading resources.`}
        error={cloudStatus.error ?? undefined}
        state="unavailable"
      />
    );
  }
  if (resourcesError) {
    return (
      <RuntimeNotice
        title={`Unable to load ${schema.displayName}.`}
        detail={`The proxy could not fetch ${schema.displayName} resources from the runtime.`}
        error={
          resourcesError instanceof Error
            ? resourcesError.message
            : "Unknown resource error"
        }
        state="unavailable"
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    );
  }
  if (resourcesLoading) {
    return (
      <RuntimeNotice
        title={`Loading ${schema.displayName}...`}
        detail={`Reading ${schema.displayName} resources from the runtime.`}
        state="pending"
        showSpinner={true}
      />
    );
  }

  return (
    <>
    {schema.notice && <p className="muted">{schema.notice}</p>}
    <ResourceTable
      schema={schema}
      resources={resources}
      selectedId={selectedId}
      deletingId={deletingId}
      onSelect={onSelect}
      onEdit={onEdit}
      onDelete={onDelete}
      canDeleteResource={canDeleteResource}
      dataPath={dataExplorerPath}
      isDeleteMulti={isDeleteMulti}
      selectedItems={selectedItems}
      onToggleSelect={onToggleSelect}
      onToggleSelectAll={onToggleSelectAll}
      isAllSelected={isAllSelected}
      region={listRegion}
      filtered={filtered}
    />
    </>
  );
}

function RuntimeNotice({
  title,
  detail,
  error,
  state,
  showSpinner,
  isRetrying,
  onRetry,
}: {
  title: string;
  detail: string;
  error?: string;
  state: "pending" | "unavailable";
  showSpinner?: boolean;
  isRetrying?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div className={`runtime-notice ${state}`}>
      {(showSpinner || isRetrying) && (
        <Loader2
          size={24}
          className="spin"
          style={{ marginBottom: 8, color: "var(--accent)" }}
        />
      )}
      <h2>{title}</h2>
      <p>{detail}</p>
      {error && <code>{error}</code>}
      {onRetry && (
        <button
          className="button"
          type="button"
          style={{ marginTop: 12 }}
          disabled={isRetrying}
          onClick={() => { if (!isRetrying) onRetry(); }}
        >
          {isRetrying ? "Retrying\u2026" : "Retry"}
        </button>
      )}
    </div>
  );
}

/** Names the resources a bulk delete will remove, shortened past three. */
function bulkDeleteNames(items: CloudResource[]): string {
  const names = items.map((item) => displayNameOf(item));
  if (names.length <= 3) return names.length === 2 ? names.join(" and ") : names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

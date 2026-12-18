import {GcpServiceAccountStateSection} from './GcpServiceAccountStateSection'
import { useLayoutEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, ChevronUp, Copy, Zap } from 'lucide-react'
import { K8sEngineDetails } from "@/features/k8s/K8sEngineDetails";
import { listLambdaTriggers } from "@/api/cloudProxyClient";
import { useCloudQueryScope } from "@/api/queries/cloudQueries";
import type { CloudProvider } from "@/types/cloud";
import {displayNameOf} from "@/lib/displayName";
import type { CloudResource, StorageObject } from "@/types/resource";
import { formatBytes } from "@/lib/format";
import { InspectorTabs, type InspectorTab } from "@/components/InspectorTabs";
import { ResourceTagsEditor } from "@/components/ResourceTagsEditor";
import { resourceTags } from "@/lib/resourceTags";
import { COPY_REFUSED_MESSAGE, useCopyToClipboard } from "@/lib/useCopyToClipboard";
import { lazyPanel } from "@/lib/lazyPanel";

const DatabaseInsightsPanel = lazyPanel(() => import("@/components/DatabaseInsightsPanel").then((m) => m.DatabaseInsightsPanel));
const LogsExplorerPanel = lazyPanel(() => import("@/components/LogsExplorerPanel").then((m) => m.LogsExplorerPanel));
const LogsQueryPanel = lazyPanel(() => import("@/components/LogsQueryPanel").then((m) => m.LogsQueryPanel));
const GcpLogsPanel = lazyPanel(() => import("@/components/GcpLogsPanel").then((m) => m.GcpLogsPanel));
const LambdaTriggerPanel = lazyPanel(() => import("@/components/LambdaTriggerPanel").then((m) => m.LambdaTriggerPanel));

interface ResourceInspectorProps {
  resource?: CloudResource;
  object?: StorageObject;
  cloud?: CloudProvider;
  runtimeReachable?: boolean;
  serviceName?: string;
  /** Whether the service's schema declares that its tags can be edited. */
  canEditTags?: boolean;
  canUpdateResource?: boolean;
  /**
   * Why the inspector shows less than the whole resource: the reason a schema
   * gives when its inspect capability is partial.
   */
  inspectNotice?: string;
}

export type { InspectorTab };

export function ResourceInspector({
  resource,
  object,
  cloud,
  runtimeReachable,
  serviceName,
  canEditTags,
  canUpdateResource,
  inspectNotice,
}: ResourceInspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('plain');
  const {copied: copiedJson, copyFailed: copyJsonFailed, copy: copyJson, reset: resetCopyJson} = useCopyToClipboard();
  const [showTriggers, setShowTriggers] = useState(false);
  const isLambda = Boolean(
    resource && (resource.service === "serverless" || resource.type === "lambda")
  );
  const resourceCloud = cloud ?? resource?.cloud;
  const isAwsLambda = isLambda && resourceCloud === "aws";
  const scope = useCloudQueryScope(resourceCloud);

  // The copy is of the resource on screen, so a resource that changes under the
  // button takes the claim of the last copy with it.
  useLayoutEffect(() => {
    resetCopyJson();
  }, [cloud, resource?.cloud, resource?.service, resource?.id, object?.key, resetCopyJson]);

  const handleCopyJson = (metadata: Record<string, unknown>) => {
    try {
      void copyJson(JSON.stringify(metadata, null, 2));
    } catch {
      // A value that cannot be written as JSON is not a value to copy, and the
      // button stays as it was.
    }
  };

  const triggersQuery = useQuery({
    queryKey: ["lambda-triggers", resourceCloud, resource?.id, ...scope],
    queryFn: ({ signal }) =>
      resource ? listLambdaTriggers(resourceCloud!, resource.id, signal) : Promise.resolve([]),
    enabled: isAwsLambda && Boolean(runtimeReachable) && Boolean(resource),
  });
  const triggerCount = triggersQuery.data?.length ?? 0;

  if (!resource) {
    return (
      <div className="resource-inspector empty compact">
        <p className="eyebrow">Resource inspector</p>
        <h2>Select a resource</h2>
        <p>Pick a resource in the table to see its details.</p>
      </div>
    );
  }

  if (object) {
    return (
      <aside className="resource-inspector">
        <div className="widget-header">
          <h2>{object.name}</h2>
          <span className="badge neutral">{object.type}</span>
        </div>
        <InspectorTabs idPrefix="object" activeTab={activeTab} onChange={setActiveTab} />
        {activeTab === 'plain' && (
          <div
            role="tabpanel"
            id="object-tabpanel-plain"
            aria-labelledby="object-tab-plain"
          >
            <div className="inspector-grid">
              <InspectorItem label="Cloud" value={resource.cloud} />
              <InspectorItem label="Resource" value={displayNameOf(resource)} />
              <InspectorItem label="Key" value={object.key} />
              <InspectorItem
                label="Size"
                value={object.size === null ? "-" : formatBytes(object.size)}
              />
              <InspectorItem
                label="Last modified"
                value={object.lastModified ?? "-"}
              />
            </div>
          </div>
        )}
        {activeTab === 'json' && (
          <InspectorJsonPanel
            idPrefix="object"
            metadata={object.metadata}
            copied={copiedJson}
            copyFailed={copyJsonFailed}
            onCopy={handleCopyJson}
          />
        )}
        {activeTab === 'table' && (
          <div
            role="tabpanel"
            id="object-tabpanel-table"
            aria-labelledby="object-tab-table"
          >
            <MetadataPanel metadata={object.metadata} />
          </div>
        )}
      </aside>
    );
  }

  if (resource.type === 'email') {
    return <EmailInspector key={resource.id} resource={resource} />
  }

  const tags = resourceTags(resource.metadata);
  const tagsUnavailable = getBooleanMetadata(resource.metadata.tagsUnavailable) ?? false;
  const versioning = getStringMetadata(resource.metadata.versioning);
  const versioningEnabled = getBooleanMetadata(
    resource.metadata.versioningEnabled,
  );
  const isDatabase =
    resource.service === "database" || resource.type === "db-instance";
  const isAwsDatabase = isDatabase && resource.cloud === "aws";
  const isK8sEngine = resource.service === "k8s" || resource.type === "cluster";
  const isLogGroup = resource.cloud === "aws" && (resource.service === "logs" || resource.type === "log-group");
  const isGcpLog = resource.cloud === "gcp" && resource.service === "logs" && resource.type === "log-group";
  const isSqsQueue =
    resource.cloud === "aws" &&
    (resource.service === "messaging" || resource.type === "queue" || resource.type === "fifo-queue");
  const isOciQueue = resource.cloud === "oci" && resource.service === "messaging" && resource.type === "queue";

  return (
    <aside className="resource-inspector">
      <div className="widget-header" style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
        <h2
          title={resource.name}
          style={{
            margin: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: "1 1 auto",
            minWidth: 0,
          }}
        >
          {resource.name}
        </h2>
        <span className="badge neutral" style={{ flexShrink: 0 }}>
          {resource.type}
        </span>
        {isLambda && resource.cloud === "aws" && (
          <button
            style={{
              marginLeft: "auto",
              flexShrink: 0,
              whiteSpace: "nowrap",
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
            }}
            className={`button compact ${showTriggers ? "primary" : "success"}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowTriggers((prev) => !prev);
            }}
          >
            <Zap size={13} style={{ flexShrink: 0 }} />
            <span>Register Trigger ({triggerCount})</span>
            {showTriggers ? <ChevronUp size={12} style={{ flexShrink: 0 }} /> : <ChevronDown size={12} style={{ flexShrink: 0 }} />}
          </button>
        )}
      </div>
      {isLambda && resource.cloud === "aws" && showTriggers && (
        <LambdaTriggerPanel
          key={resource.id}
          cloud={cloud ?? resource.cloud}
          resource={resource}
          runtimeReachable={runtimeReachable ?? false}
          initialRegisterOpen={true}
          onClose={() => setShowTriggers(false)}
        />
      )}
      <InspectorTabs idPrefix="inspector" activeTab={activeTab} onChange={setActiveTab} />
      {inspectNotice && (
        <p className="muted compact-text" role="note">
          {inspectNotice}
        </p>
      )}

      {activeTab === 'plain' && (
        <div
          role="tabpanel"
          id="inspector-tabpanel-plain"
          aria-labelledby="inspector-tab-plain"
        >
          <div className="inspector-grid">
            <InspectorItem label="Cloud" value={resource.cloud} />
            <InspectorItem label="Service" value={serviceName ?? resource.service} />
            <InspectorItem label="Region" value={resource.region ?? "-"} />
            <InspectorItem label="Created at" value={resource.createdAt ?? "-"} />
            {resource.status && (
              <InspectorItem label="Status" value={resource.status} />
            )}
            {resource.engine && (
              <InspectorItem label="Engine" value={resource.engine} />
            )}
            {resource.version && (
              <InspectorItem label="Version" value={resource.version} />
            )}
            {resource.instanceClass && (
              <InspectorItem label="Class" value={resource.instanceClass} />
            )}
            {versioning && (
              <InspectorItem
                label="Versioning"
                value={
                  resource.cloud === "aws" && versioning === "Unknown"
                    ? "Unknown (could not be read)"
                    : versioning
                }
              />
            )}
            {versioningEnabled !== null && (
              <InspectorItem
                label="Versioning enabled"
                value={versioningEnabled ? "Yes" : "No"}
              />
            )}
            {getStringMetadata(resource.metadata.arn) && !isLambda && (
              <InspectorItem
                label="ARN"
                value={getStringMetadata(resource.metadata.arn)!}
              />
            )}
            {isLambda && (
              <>
                <InspectorItem
                  label="Runtime"
                  value={getStringMetadata(resource.metadata.runtime) ?? "-"}
                />
                <InspectorItem
                  label="Handler"
                  value={getStringMetadata(resource.metadata.handler) ?? "-"}
                />
                <InspectorItem
                  label="Package type"
                  value={getStringMetadata(resource.metadata.packageType) ?? "-"}
                />
              </>
            )}
          </div>
          <section className="inspector-section">
            <p className="metric-label">Tags</p>
            {tagsUnavailable ? (
              <p className="muted compact-text">
                Tags unavailable: the provider denied or failed the tag lookup.
              </p>
            ) : tags.length === 0 ? (
              <p className="muted compact-text">
                No tags returned for this resource.
              </p>
            ) : (
              <div className="metadata-tags">
                {tags.map((tag) => (
                  <span className="metadata-tag" key={`${tag.key}:${tag.value}`}>
                    <strong>{tag.key}</strong>
                    <span>{tag.value}</span>
                  </span>
                ))}
              </div>
            )}
            {!canEditTags && resource?.unavailableActions?.updateTags && (
              <p className="muted compact-text">{resource.unavailableActions.updateTags}</p>
            )}
            {canEditTags && resource && (
              <ResourceTagsEditor
                key={resource.id}
                resource={resource}
                cloud={resourceCloud ?? resource.cloud}
                tags={tags}
                runtimeReachable={runtimeReachable ?? false}
              />
            )}
          </section>
          {isDatabase && (
            <DatabaseConnectionsSection metadata={resource.metadata} />
          )}
          {isAwsDatabase && <DatabaseLifecycleSection status={resource.status} />}
          {isDatabase && !isAwsDatabase && (
            <ProviderDatabaseSection cloud={resource.cloud} />
          )}
          {isK8sEngine && (
            <K8sEngineDetails cloud={resource.cloud} clusterName={resource.name} />
          )}
          {isLambda && (
            <section className="inspector-section">
              <p className="metric-label">Lambda Details</p>
              <div className="inspector-grid compact-grid">
                <InspectorItem
                  label="ARN"
                  value={getStringMetadata(resource.metadata.arn) ?? "-"}
                />
                <InspectorItem
                  label="Last modified"
                  value={getStringMetadata(resource.metadata.lastModified) ?? "-"}
                />
                <InspectorItem
                  label="Memory"
                  value={
                    getNumberMetadata(resource.metadata.memorySize) === null
                      ? "-"
                      : `${getNumberMetadata(resource.metadata.memorySize)} MB`
                  }
                />
                <InspectorItem
                  label="Timeout"
                  value={
                    getNumberMetadata(resource.metadata.timeout) === null
                      ? "-"
                      : `${getNumberMetadata(resource.metadata.timeout)}s`
                  }
                />
              </div>
            </section>
          )}
          {isSqsQueue && (
            <section className="inspector-section">
              <p className="metric-label">Queue details</p>
              <div className="inspector-grid compact-grid">
                <InspectorItem
                  label="Visibility timeout"
                  value={
                    getNumberMetadata(resource.metadata.visibilityTimeout) !== null
                      ? `${getNumberMetadata(resource.metadata.visibilityTimeout)}s`
                      : "-"
                  }
                />
                <InspectorItem
                  label="Retention period"
                  value={
                    getNumberMetadata(resource.metadata.messageRetentionPeriod) !== null
                      ? `${getNumberMetadata(resource.metadata.messageRetentionPeriod)}s`
                      : "-"
                  }
                />
                <InspectorItem
                  label="Delivery delay"
                  value={
                    getNumberMetadata(resource.metadata.delaySeconds) !== null
                      ? `${getNumberMetadata(resource.metadata.delaySeconds)}s`
                      : "-"
                  }
                />
                <InspectorItem
                  label="Max message size"
                  value={
                    getNumberMetadata(resource.metadata.maximumMessageSize) !== null
                      ? formatBytes(getNumberMetadata(resource.metadata.maximumMessageSize)!)
                      : "-"
                  }
                />
                <InspectorItem
                  label="Receive wait time"
                  value={
                    getNumberMetadata(resource.metadata.receiveMessageWaitTimeSeconds) !== null
                      ? `${getNumberMetadata(resource.metadata.receiveMessageWaitTimeSeconds)}s`
                      : "-"
                  }
                />
                <InspectorItem
                  label="Messages in flight"
                  value={
                    getNumberMetadata(resource.metadata.messagesInFlight) !== null
                      ? `${getNumberMetadata(resource.metadata.messagesInFlight)}`
                      : "-"
                  }
                />
                <InspectorItem
                  label="Messages delayed"
                  value={
                    getNumberMetadata(resource.metadata.messagesDelayed) !== null
                      ? `${getNumberMetadata(resource.metadata.messagesDelayed)}`
                      : "-"
                  }
                />
              </div>
            </section>
          )}
          {isOciQueue && (
            <section className="inspector-section">
              <p className="metric-label">Queue details</p>
              <div className="inspector-grid compact-grid">
                <InspectorItem
                  label="Visibility timeout"
                  value={getNumberMetadata(resource.metadata.visibilityInSeconds) !== null
                    ? `${getNumberMetadata(resource.metadata.visibilityInSeconds)}s` : "-"}
                />
                <InspectorItem
                  label="Retention period"
                  value={getNumberMetadata(resource.metadata.retentionInSeconds) !== null
                    ? `${getNumberMetadata(resource.metadata.retentionInSeconds)}s` : "-"}
                />
                <InspectorItem
                  label="Dead Letter Delivery Count"
                  value={getNumberMetadata(resource.metadata.deadLetterQueueDeliveryCount) !== null
                    ? `${getNumberMetadata(resource.metadata.deadLetterQueueDeliveryCount)}` : "-"}
                />
                <InspectorItem
                  label="Visible messages"
                  value={getNumberMetadata(resource.metadata.approximateMessages) !== null
                    ? `${getNumberMetadata(resource.metadata.approximateMessages)}` : "-"}
                />
                <InspectorItem
                  label="Messages in flight"
                  value={getNumberMetadata(resource.metadata.messagesInFlight) !== null
                    ? `${getNumberMetadata(resource.metadata.messagesInFlight)}` : "-"}
                />
                <InspectorItem
                  label="Dead Letter Messages"
                  value={getNumberMetadata(resource.metadata.deadLetterMessages) !== null
                    ? `${getNumberMetadata(resource.metadata.deadLetterMessages)}` : "-"}
                />
              </div>
            </section>
          )}
        </div>
      )}

      {activeTab === 'json' && (
        <InspectorJsonPanel
          idPrefix="inspector"
          metadata={resource.metadata}
          copied={copiedJson}
          copyFailed={copyJsonFailed}
          onCopy={handleCopyJson}
        />
      )}

      {activeTab === 'table' && (
        <div
          role="tabpanel"
          id="inspector-tabpanel-table"
          aria-labelledby="inspector-tab-table"
        >
          <MetadataPanel metadata={resource.metadata} />
        </div>
      )}

      {isLogGroup && cloud && (
        <>
          <LogsQueryPanel cloud={cloud} logGroupName={resource.id} runtimeReachable={runtimeReachable ?? false} />
          <LogsExplorerPanel cloud={cloud} resource={resource} runtimeReachable={runtimeReachable ?? false} />
        </>
      )}
      {canUpdateResource && resource.cloud === 'gcp' && resource.type === 'serviceAccount' && (
        <GcpServiceAccountStateSection key={resource.id} resource={resource} runtimeReachable={runtimeReachable ?? false} />
      )}
      {isAwsDatabase && (resource.engine === "postgres" || resource.engine === "aurora-postgresql") && (
        <DatabaseInsightsPanel key={JSON.stringify([...scope, resource.id])} id={resource.id} reachable={Boolean(runtimeReachable)} />
      )}
      {isGcpLog && <GcpLogsPanel key={resource.id} logName={resource.id} runtimeReachable={runtimeReachable ?? false} />}
    </aside>
  );
}

function EmailInspector({ resource }: { resource: CloudResource }) {
  const [tab, setTab] = useState<'preview' | 'text' | 'raw'>('preview')
  const source = getStringMetadata(resource.metadata.source) ?? '-'
  const toAddresses = getStringList(resource.metadata.toAddresses)
  const ccAddresses = getStringList(resource.metadata.ccAddresses)
  const bccAddresses = getStringList(resource.metadata.bccAddresses)
  const replyToAddresses = getStringList(resource.metadata.replyToAddresses)
  const textBody = getStringMetadata(resource.metadata.textBody)
  const htmlBody = getStringMetadata(resource.metadata.htmlBody)
  const rawData = getStringMetadata(resource.metadata.rawData)
  const hasPreview = Boolean(htmlBody || textBody)
  const activeTab = tab === 'preview' && !hasPreview ? (rawData ? 'raw' : 'text') : tab

  return (
    <aside className="resource-inspector">
      <div className="widget-header">
        <h2 title={displayNameOf(resource)}>{displayNameOf(resource)}</h2>
        <span className="badge neutral">{getStringMetadata(resource.metadata.messageType) ?? 'email'}</span>
      </div>
      <div className="inspector-grid">
        <InspectorItem label="From" value={source} />
        <InspectorItem label="To" value={toAddresses.join(', ') || '-'} />
        {ccAddresses.length > 0 && <InspectorItem label="Cc" value={ccAddresses.join(', ')} />}
        {bccAddresses.length > 0 && <InspectorItem label="Bcc" value={bccAddresses.join(', ')} />}
        {replyToAddresses.length > 0 && <InspectorItem label="Reply-To" value={replyToAddresses.join(', ')} />}
        <InspectorItem label="Captured at" value={resource.createdAt ?? '-'} />
      </div>
      <section className="inspector-section">
        <div className="drawer-tabs" style={{ marginBottom: 10 }}>
          <button className={`drawer-tab ${activeTab === 'preview' ? 'active' : ''}`} disabled={!hasPreview} onClick={() => setTab('preview')}>Preview</button>
          <button className={`drawer-tab ${activeTab === 'text' ? 'active' : ''}`} disabled={!textBody} onClick={() => setTab('text')}>Text</button>
          <button className={`drawer-tab ${activeTab === 'raw' ? 'active' : ''}`} disabled={!rawData} onClick={() => setTab('raw')}>Raw</button>
        </div>
        {activeTab === 'preview' && htmlBody ? (
          <iframe
            title="Email HTML preview"
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={safeEmailDocument(htmlBody)}
            style={{ width: '100%', minHeight: 260, border: '1px solid var(--border)', borderRadius: 4, background: '#fff' }}
          />
        ) : activeTab === 'preview' ? (
          <pre className="metadata-block" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{textBody ?? 'No preview content captured.'}</pre>
        ) : activeTab === 'text' ? (
          <pre className="metadata-block" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{textBody ?? 'No text body captured.'}</pre>
        ) : (
          <pre className="metadata-block" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>{rawData ?? 'No raw MIME data captured.'}</pre>
        )}
      </section>
    </aside>
  )
}

function safeEmailDocument(html: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"></head><body>${html}</body></html>`
}

function ProviderDatabaseSection({ cloud }: { cloud: string }) {
  const label =
    cloud === "azure"
      ? "Azure database"
      : cloud === "gcp"
        ? "Google Cloud SQL"
        : "Database";

  return (
    <section className="inspector-section">
      <p className="metric-label">Lifecycle</p>
      <p className="muted compact-text">
        This view shows {label} metadata only. Lifecycle and snapshot actions
        are not available here.
      </p>
    </section>
  );
}

function DatabaseConnectionsSection({
  metadata,
}: {
  metadata: Record<string, unknown>;
}) {
  const endpoint = getRecordMetadata(metadata.endpoint);
  const subnetGroup = getRecordMetadata(metadata.subnetGroup);
  const securityGroups = getSecurityGroups(metadata.vpcSecurityGroups);
  const address = getStringMetadata(endpoint?.address);
  const port = getNumberMetadata(endpoint?.port);
  const vpcId = getStringMetadata(subnetGroup?.vpcId);
  const subnetGroupName = getStringMetadata(subnetGroup?.name);
  const subnetGroupStatus = getStringMetadata(subnetGroup?.status);

  return (
    <section className="inspector-section">
      <p className="metric-label">Connections</p>
      <div className="inspector-grid compact-grid">
        <InspectorItem label="Endpoint" value={address ?? "-"} />
        <InspectorItem
          label="Port"
          value={port === null ? "-" : String(port)}
        />
        <InspectorItem label="VPC" value={vpcId ?? "-"} />
        <InspectorItem label="Subnet group" value={subnetGroupName ?? "-"} />
        <InspectorItem label="Subnet status" value={subnetGroupStatus ?? "-"} />
        <InspectorItem
          label="Security groups"
          value={`${securityGroups.length}`}
        />
      </div>
      {securityGroups.length > 0 && (
        <div className="metadata-tags">
          {securityGroups.map((group) => (
            <span className="metadata-tag" key={`${group.id}:${group.status}`}>
              <strong>{group.id}</strong>
              <span>{group.status}</span>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

function DatabaseLifecycleSection({ status }: { status?: string | null }) {
  return (
    <section className="inspector-section">
      <p className="metric-label">Lifecycle</p>
      <div className="lifecycle-actions">
        <button className="button compact" type="button" disabled>
          Start
        </button>
        <button className="button compact" type="button" disabled>
          Stop
        </button>
      </div>
      <p className="muted compact-text">
        Current status: {status ?? "unknown"}. Start and stop are not supported
        by the local Floci RDS runtime.
      </p>
    </section>
  );
}


function InspectorItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="metric-label">{label}</p>
      <p className="metric-value mono">{value}</p>
    </div>
  );
}

function InspectorJsonPanel({
  idPrefix,
  metadata,
  copied,
  copyFailed,
  onCopy,
}: {
  idPrefix: "object" | "inspector";
  metadata: Record<string, unknown>;
  copied: boolean;
  copyFailed: boolean;
  onCopy: (metadata: Record<string, unknown>) => void;
}) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-tabpanel-json`}
      aria-labelledby={`${idPrefix}-tab-json`}
      style={{ position: "relative" }}
    >
      <button
        className="button compact"
        type="button"
        title="Copy JSON data"
        style={{
          position: "absolute",
          top: "8px",
          right: "8px",
          zIndex: 2,
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          fontSize: "11px",
          padding: "2px 8px",
          height: "24px",
        }}
        onClick={() => onCopy(metadata)}
      >
        {copied ? (
          <Check size={12} style={{ color: "var(--status-ok)" }} />
        ) : (
          <Copy size={12} />
        )}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      {/* The button sits over the top of the JSON, so the alert takes its place
          below the button and the JSON closes up under it. */}
      {copyFailed && (
        <div style={{ padding: "40px 8px 0" }}>
          <p className="form-error" role="alert" style={{ margin: 0 }}>
            {COPY_REFUSED_MESSAGE}
          </p>
        </div>
      )}
      <pre
        className="metadata-block"
        style={{ borderTop: "none", paddingTop: copyFailed ? "8px" : "36px" }}
      >
        {JSON.stringify(metadata, null, 2)}
      </pre>
    </div>
  );
}

function MetadataPanel({ metadata }: { metadata: Record<string, unknown> }) {
  const rows = Object.entries(metadata).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );

  if (rows.length === 0) {
    return (
      <div className="metadata-block empty-metadata">
        <span>No metadata returned</span>
      </div>
    );
  }

  return (
    <div className="metadata-block metadata-table">
      {rows.map(([key, value]) => (
        <div key={key}>
          <span>{humanizeKey(key)}</span>
          <code>{formatMetadataValue(value)}</code>
        </div>
      ))}
    </div>
  );
}

function formatMetadataValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    if (value.every((entry) => entry === null || typeof entry !== "object")) return value.map(String).join(", ");
    return JSON.stringify(value);
  }
  if (value && typeof value === "object") {
    return Object.keys(value).length === 0 ? "None" : JSON.stringify(value);
  }
  return String(value);
}

const KEY_ACRONYMS: Record<string, string> = {
  arn: "ARN", cidr: "CIDR", dns: "DNS", id: "ID", ids: "IDs", ip: "IP", kms: "KMS",
  ttl: "TTL", uri: "URI", url: "URL", vpc: "VPC",
};

function humanizeKey(value: string): string {
  const words = value
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => KEY_ACRONYMS[word.toLowerCase()] ?? (/^[A-Z0-9]{2,}s?$/.test(word) ? word : word.toLowerCase()));
  const [first = "", ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(" ");
}


function getStringMetadata(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function getStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function getBooleanMetadata(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function getNumberMetadata(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function getRecordMetadata(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function getSecurityGroups(
  value: unknown,
): Array<{ id: string; status: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const group = item as Record<string, unknown>;
    return typeof group.id === "string"
      ? [
        {
          id: group.id,
          status: typeof group.status === "string" ? group.status : "-",
        },
      ]
      : [];
  });
}

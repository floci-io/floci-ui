import { useState, type FormEvent } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { databaseInsights, type InsightsFilter, type InsightsRange } from "@/api/cloudProxyClient";
import { useCloudQueryScope } from "@/api/queries/cloudQueries";
import "./databaseInsights.css";

type MetricKey = { Dimensions?: Record<string, string>; Total?: number };
type Overview = {
  monitoring: string;
  points: { Timestamp: string; Value: number }[];
  period: number;
  sql: MetricKey[];
  waits: MetricKey[];
  locks: boolean;
  plans: boolean;
};
type Details = { Value?: string; Status?: string };
type Group = "locks" | "plans";
type DimensionPage = { keys: MetricKey[]; nextToken?: string };
type ReportSummary = { AnalysisReportId: string; StartTime: string; EndTime: string; Status: string };
type ReportPage = { reports: ReportSummary[]; nextToken?: string };
type Report = {
  Status?: string;
  Insights?: {
    InsightId: string;
    Description?: string;
    Recommendations?: { RecommendationId: string; RecommendationDescription?: string }[];
  }[];
};
type LockEdge = { blockingPid: number; blockedPid: number; waitEvent: string; sqlId?: string };
type LockBranch = { pid: number; edge?: LockEdge; children: LockBranch[]; seen: boolean };

const ranges = [
  { label: "Last 2 minutes", minutes: 2 },
  { label: "Last 15 minutes", minutes: 15 },
  { label: "Last hour", minutes: 60 },
  { label: "Last 24 hours", minutes: 1440 },
];

function recent(minutes: number): InsightsRange {
  const now = Date.now();
  return { start: new Date(now - minutes * 60_000).toISOString(), end: new Date(now).toISOString() };
}

function localInput(iso: string) {
  const date = new Date(iso);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

function dateLabel(iso: string) {
  return new Date(iso).toLocaleString();
}

function loadLabel(value: number | undefined) {
  return value === undefined ? "Unavailable" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value);
}

function QueryError({ error }: { error: Error }) {
  return <p role="alert">{error.message}</p>;
}

export function DatabaseInsightsPanel({ id, reachable }: { id: string; reachable: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="insights-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Database Insights</summary>
      {open && (reachable ? <InsightsContent id={id} /> : <p>Connect to Floci to view database telemetry.</p>)}
    </details>
  );
}

function InsightsContent({ id }: { id: string }) {
  const client = useQueryClient();
  const scope = useCloudQueryScope("aws");
  const queryKey = ["database-insights", id, ...scope];
  const [minutes, setMinutes] = useState(15);
  const [range, setRange] = useState(() => recent(15));
  const [filter, setFilter] = useState<InsightsFilter>({});
  const [rangeError, setRangeError] = useState("");
  const [diagnostic, setDiagnostic] = useState<Group>();
  const overview = useQuery({
    queryKey: [...queryKey, "overview", range, filter],
    queryFn: async ({ signal }) => ({
      ...await databaseInsights<Overview>(id, { action: "overview", ...range, filter }, signal),
      range,
    }),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const sql = useQuery({
    queryKey: [...queryKey, "sql", filter.sqlId],
    queryFn: ({ signal }) => databaseInsights<Details>(id, { action: "detail", group: "sql", key: filter.sqlId! }, signal),
    enabled: Boolean(filter.sqlId),
    retry: false,
  });

  function selectRange(value: number) {
    setMinutes(value);
    setRangeError("");
    if (value) setRange(recent(value));
  }

  function applyCustomRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const start = new Date(String(input.get("start")));
    const end = new Date(String(input.get("end")));
    if (!(+start < +end) || +end - +start > 7 * 86_400_000 || +end > Date.now()) {
      setRangeError("Choose a past range of up to seven days with the start before the end.");
      return;
    }
    setRangeError("");
    setRange({ start: start.toISOString(), end: end.toISOString() });
  }

  function refresh() {
    if (minutes) {
      setRange(recent(minutes));
    } else {
      void client.invalidateQueries({ queryKey });
    }
  }

  const data = overview.data;
  return (
    <div className="insights-content">
      <div className="insights-controls">
        <label>Time range{" "}
          <select value={minutes} onChange={(event) => selectRange(Number(event.target.value))}>
            {ranges.map((item) => <option key={item.minutes} value={item.minutes}>{item.label}</option>)}
            <option value={0}>Custom</option>
          </select>
        </label>
        <button className="button compact" type="button" onClick={refresh}>
          Refresh
        </button>
      </div>
      {!minutes && (
        <form className="insights-controls" onSubmit={applyCustomRange}>
          <label>Start <input name="start" type="datetime-local" step="1" required defaultValue={localInput(range.start)} /></label>
          <label>End <input name="end" type="datetime-local" step="1" required defaultValue={localInput(range.end)} /></label>
          <button className="button compact" type="submit">Apply</button>
        </form>
      )}
      {rangeError && <p role="alert">{rangeError}</p>}
      {overview.isFetching && <p role="status">Loading database telemetry…</p>}
      {overview.error && <QueryError error={overview.error} />}
      {data && (
        <>
          <p>Monitoring {data.monitoring.toLowerCase()}</p>
          <LoadChart points={data.points} period={data.period} range={data.range} />
          <Breakdown title="Top SQL" rows={data.sql} keyName="db.sql.id" labelName="db.sql.statement"
            selected={filter.sqlId} select={(sqlId) => setFilter({ ...filter, sqlId })} />
          {filter.sqlId && (
            <section>
              <h3>SQL detail</h3>
              {sql.isPending && <p role="status">Loading SQL…</p>}
              {sql.error && <QueryError error={sql.error} />}
              {sql.data && (sql.data.Value ? <pre>{sql.data.Value}</pre> : <p>SQL text is unavailable.</p>)}
            </section>
          )}
          <Breakdown title="Wait events" rows={data.waits} keyName="db.wait_event.name" labelName="db.wait_event.name"
            selected={filter.wait} select={(wait) => setFilter({ ...filter, wait })} />
          <div className="insights-controls">
            {data.locks && <button type="button" className="button compact" aria-pressed={diagnostic === "locks"}
              onClick={() => setDiagnostic(diagnostic === "locks" ? undefined : "locks")}>Lock trees</button>}
            {data.plans && <button type="button" className="button compact" aria-pressed={diagnostic === "plans"}
              onClick={() => setDiagnostic(diagnostic === "plans" ? undefined : "plans")}>Execution plans</button>}
          </div>
          {((diagnostic === "locks" && data.locks) || (diagnostic === "plans" && data.plans)) && (
            <Diagnostics key={JSON.stringify([diagnostic, range, filter])} id={id} queryKey={queryKey}
              range={range} filter={filter} group={diagnostic} selectSql={(sqlId) => setFilter({ ...filter, sqlId })} />
          )}
        </>
      )}
      <Reports id={id} queryKey={queryKey} range={range} />
    </div>
  );
}

function LoadChart({ points, period, range }: { points: Overview["points"]; period: number; range: InsightsRange }) {
  const peak = Math.max(1, ...points.map((point) => point.Value));
  const start = Date.parse(range.start);
  const span = Date.parse(range.end) - start;
  return (
    <section>
      <h3>Database load</h3>
      <p>Average active sessions</p>
      {points.length ? (
        <>
          <div className="insights-chart" role="img" aria-label={`Database load. Peak ${loadLabel(Math.max(...points.map((point) => point.Value)))} average active sessions.`}>
            {points.map((point) => {
              const offset = Date.parse(point.Timestamp) - start;
              const left = Math.max(0, offset / span * 100);
              const right = Math.min(100, (offset + period * 1000) / span * 100);
              const width = Math.max(0, right - left);
              return <span key={point.Timestamp} title={`${dateLabel(point.Timestamp)} · ${loadLabel(point.Value)}`}
                style={{ left: `${left}%`, width: `${width}%`, height: `${point.Value / peak * 100}%` }} />;
            })}
          </div>
          <div className="insights-axis"><time>{dateLabel(range.start)}</time><time>{dateLabel(range.end)}</time></div>
          <details>
            <summary>Load data</summary>
            <ul>{points.map((point) => <li key={point.Timestamp}>{dateLabel(point.Timestamp)} · {loadLabel(point.Value)}</li>)}</ul>
          </details>
        </>
      ) : <p>No load samples in this time range.</p>}
    </section>
  );
}

function Breakdown({ title, rows, keyName, labelName, selected, select }: {
  title: string; rows: MetricKey[]; keyName: string; labelName: string;
  selected?: string; select: (key?: string) => void;
}) {
  return (
    <section>
      <h3>{title}</h3>
      {selected && <button className="button compact" type="button" onClick={() => select()}>Clear {title === "Top SQL" ? "SQL" : "wait"} filter</button>}
      {rows.length ? (
        <table className="insights-table">
          <thead><tr><th scope="col">{title === "Top SQL" ? "Statement" : "Wait"}</th><th scope="col">Avg. load</th></tr></thead>
          <tbody>{rows.map((row) => {
            const key = row.Dimensions?.[keyName];
            if (!key) return null;
            return <tr key={key}>
              <td><button type="button" aria-pressed={selected === key} onClick={() => select(selected === key ? undefined : key)}>
                {row.Dimensions?.[labelName] ?? key}
              </button></td>
              <td>{loadLabel(row.Total)}</td>
            </tr>;
          })}</tbody>
        </table>
      ) : <p>No matching samples.</p>}
    </section>
  );
}

function Diagnostics({ id, queryKey, range, filter, group, selectSql }: {
  id: string; queryKey: unknown[]; range: InsightsRange; filter: InsightsFilter; group: Group; selectSql: (id: string) => void;
}) {
  const [selection, setSelection] = useState("");
  const dimensions = useInfiniteQuery({
    queryKey: [...queryKey, group, range, filter],
    queryFn: ({ signal, pageParam }) =>
      databaseInsights<DimensionPage>(id, { action: "dimensions", group, ...range, filter, nextToken: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextToken,
    retry: false,
  });
  const dimension = group === "locks" ? "db.lock_snapshot.id" : "db.execution_plan.id";
  const keys = [...new Set(dimensions.data?.pages.flatMap((page) =>
    page.keys.flatMap((item) => item.Dimensions?.[dimension] ?? [])))];
  if (group === "locks") keys.sort((a, b) => Number(b) - Number(a));
  const key = keys.includes(selection) ? selection : keys[0];
  const detail = useQuery({
    queryKey: [...queryKey, "detail", group, key],
    queryFn: ({ signal }) => databaseInsights<Details>(id, { action: "detail", group, key: key! }, signal),
    enabled: Boolean(key),
    retry: false,
  });
  const label = group === "locks" ? "Lock snapshot" : "Execution plan";

  return (
    <section>
      <h3>{group === "locks" ? "Lock trees" : "Execution plans"}</h3>
      {dimensions.isPending && <p role="status">Finding captured diagnostics…</p>}
      {dimensions.error && <QueryError error={dimensions.error} />}
      {dimensions.data && !keys.length && <p>No {group === "locks" ? "lock snapshots" : "execution plans"} captured for this selection.</p>}
      {key && (
        <label>{label}{" "}
          <select value={key} onChange={(event) => setSelection(event.target.value)}>
            {keys.map((item) => <option key={item} value={item}>
              {group === "locks" ? dateLabel(new Date(Number(item) * 1000).toISOString()) : item.slice(0, 16)}
            </option>)}
          </select>
        </label>
      )}
      {dimensions.hasNextPage && (
        <button className="button compact" type="button" disabled={dimensions.isFetching}
          onClick={() => void dimensions.fetchNextPage({ cancelRefetch: false })}>
          {dimensions.isFetchingNextPage ? "Loading more…" : group === "locks" ? "More lock snapshots" : "More execution plans"}
        </button>
      )}
      {key && detail.isPending && <p role="status">Loading {label.toLowerCase()}…</p>}
      {detail.error && <QueryError error={detail.error} />}
      {detail.data?.Value && (group === "locks"
        ? <LockTree raw={detail.data.Value} selectSql={selectSql} />
        : <pre>{formatPlan(detail.data.Value)}</pre>)}
      {detail.data && !detail.data.Value && <p>{label} is unavailable.</p>}
    </section>
  );
}

function formatPlan(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function LockTree({ raw, selectSql }: { raw: string; selectSql: (id: string) => void }) {
  let edges: LockEdge[];
  try {
    const snapshot = JSON.parse(raw) as { edges?: LockEdge[] };
    if (!Array.isArray(snapshot.edges)) return <pre>{formatPlan(raw)}</pre>;
    edges = snapshot.edges;
  } catch {
    return <pre>{raw}</pre>;
  }
  const byBlocker = new Map<number, LockEdge[]>();
  for (const edge of edges) {
    const children = byBlocker.get(edge.blockingPid) ?? [];
    children.push(edge);
    byBlocker.set(edge.blockingPid, children);
  }
  const blocked = new Set(edges.map((edge) => edge.blockedPid));
  const visited = new Set<number>();
  function branch(pid: number, edge?: LockEdge): LockBranch {
    const seen = visited.has(pid);
    visited.add(pid);
    return { pid, edge, seen, children: seen ? [] : (byBlocker.get(pid) ?? []).map((child) => branch(child.blockedPid, child)) };
  }
  const roots = [...byBlocker.keys()].filter((pid) => !blocked.has(pid)).map((pid) => branch(pid));
  for (const pid of byBlocker.keys()) {
    if (!visited.has(pid)) roots.push(branch(pid));
  }
  function render(nodes: LockBranch[]) {
    return <ul>{nodes.map(({ pid, edge, seen, children }) => <li key={pid}>
      {pid === 0 ? "Prepared transaction" : `PID ${pid}`}{edge && ` · ${edge.waitEvent}`}{seen && " · see other branch"}{" "}
      {edge?.sqlId && <button className="button compact" type="button" onClick={() => selectSql(edge.sqlId!)}>View SQL</button>}
      {children.length > 0 && render(children)}
    </li>)}</ul>;
  }
  return <div className="insights-lock-tree">{render(roots)}</div>;
}

function Reports({ id, queryKey, range }: { id: string; queryKey: unknown[]; range: InsightsRange }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const listKey = [...queryKey, "reports"];
  const nextToken = pages[pages.length - 1];
  const list = useQuery({
    queryKey: [...listKey, nextToken],
    queryFn: ({ signal }) => databaseInsights<ReportPage>(id, { action: "listReports", nextToken }, signal),
    enabled: open,
    retry: false,
  });
  const report = useQuery({
    queryKey: [...queryKey, "report", selected],
    queryFn: ({ signal }) => databaseInsights<Report>(id, { action: "getReport", reportId: selected }, signal),
    enabled: open && Boolean(selected),
    refetchInterval: (query) => query.state.data?.Status === "RUNNING" ? 2000 : false,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => databaseInsights<{ reportId: string }>(id, { action: "createReport", ...range }),
    onSuccess: ({ reportId }) => {
      setSelected(reportId);
      setPages([undefined]);
      void client.invalidateQueries({ queryKey: listKey });
    },
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Analysis reports</summary>
      {open && (
        <section>
          {list.isPending && <p role="status">Loading reports…</p>}
          {list.error && <QueryError error={list.error} />}
          {list.data && (
            <>
              <button className="button compact" type="button" disabled={create.isPending} onClick={() => create.mutate()}>
                {create.isPending ? "Analyzing…" : "Analyze selected range"}
              </button>
              {list.data.reports.length ? <ul>{list.data.reports.map((item) => (
                <li key={item.AnalysisReportId}>
                  <button className="button compact" type="button" aria-pressed={selected === item.AnalysisReportId}
                    onClick={() => setSelected(item.AnalysisReportId)}>
                    {dateLabel(item.StartTime)} to {dateLabel(item.EndTime)} · {item.Status.toLowerCase()}
                  </button>
                </li>
              ))}</ul> : <p>No analysis reports.</p>}
              <div className="insights-controls">
                {pages.length > 1 && <button className="button compact" type="button" onClick={() => setPages(pages.slice(0, -1))}>Previous reports</button>}
                {list.data.nextToken && <button className="button compact" type="button" onClick={() => setPages([...pages, list.data.nextToken])}>More reports</button>}
              </div>
            </>
          )}
          {create.error && <QueryError error={create.error} />}
          {selected && report.isPending && <p role="status">Loading report…</p>}
          {report.error && <QueryError error={report.error} />}
          {report.data && (
            <div>
              <p>Report {report.data.Status?.toLowerCase()}</p>
              {report.data.Insights?.map((insight) => (
                <div key={insight.InsightId}>
                  <p>{insight.Description}</p>
                  {insight.Recommendations?.map((item) => <p key={item.RecommendationId}>{item.RecommendationDescription}</p>)}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </details>
  );
}

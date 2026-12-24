import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseInsights } from "@/api/cloudProxyClient";
import { DatabaseInsightsPanel } from "./DatabaseInsightsPanel";

vi.mock("@/api/cloudProxyClient", () => ({ databaseInsights: vi.fn() }));

const mock = vi.mocked(databaseInsights);
const statement = "SELECT pg_advisory_xact_lock(54321)";
const wait = "Lock:advisory";

function overviewFor(start: string) {
  return {
    monitoring: "ENABLED", period: 60, locks: true, plans: true,
    points: [{ Timestamp: start, Value: 1 }],
    sql: [{ Dimensions: { "db.sql.id": "digest", "db.sql.statement": statement }, Total: 1 }],
    waits: [{ Dimensions: { "db.wait_event.name": wait }, Total: 1 }],
  };
}

async function openInsights() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DatabaseInsightsPanel id="orders" reachable />
    </QueryClientProvider>,
  );
  await user.click(screen.getByText("Database Insights"));
  expect(await screen.findByText("Monitoring enabled")).toBeVisible();
  return user;
}

beforeEach(() => { mock.mockReset(); });

describe("Database Insights", () => {
  it("uses the selected chart window for blocked SQL, lock trees, plans and reports", async () => {
    mock.mockImplementation(async (_id, input) => {
      switch (input.action) {
        case "overview":
          return overviewFor(input.start);
        case "dimensions":
          return { keys: [{ Dimensions: input.group === "locks"
            ? { "db.lock_snapshot.id": "1780000000" }
            : { "db.execution_plan.id": "plan-id" } }] };
        case "detail":
          if (input.group === "sql") return { Value: `${statement} /* full text */` };
          if (input.group === "locks") {
            return { Value: JSON.stringify({ edges: [{ blockingPid: 11, blockedPid: 12, waitEvent: "Lock:advisory", sqlId: "digest" }] }) };
          }
          return { Value: JSON.stringify({ Plan: { "Node Type": "Result" } }) };
        case "listReports":
          return { reports: [] };
        case "createReport":
          return { reportId: "report-0123456789abcdef0" };
        case "getReport":
          return { Status: "SUCCEEDED", Insights: [{ InsightId: "lock", Description: "Lock contention observed." }] };
      }
    });

    const user = await openInsights();
    expect(screen.getByRole("img", { name: /peak 1/i })).toBeVisible();
    const overview = mock.mock.calls[0][1];
    await user.click(screen.getByRole("button", { name: "Lock:advisory" }));
    expect(await screen.findByRole("button", { name: statement })).toBeVisible();
    await user.click(screen.getByRole("button", { name: statement }));
    expect(await screen.findByText(`${statement} /* full text */`)).toBeVisible();
    const { start, end } = overview as { start: string; end: string };
    expect(mock).toHaveBeenCalledWith("orders", expect.objectContaining({
      action: "overview", start, end, filter: { wait: "Lock:advisory", sqlId: "digest" },
    }), expect.any(AbortSignal));

    await user.click(screen.getByRole("button", { name: "Lock trees" }));
    const root = await screen.findByText("PID 11");
    expect(within(root).getByText(/PID 12/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Execution plans" }));
    expect(await screen.findByText(/"Node Type": "Result"/)).toBeVisible();

    await user.click(screen.getByText("Analysis reports"));
    await user.click(await screen.findByRole("button", { name: "Analyze selected range" }));
    expect(await screen.findByText("Lock contention observed.")).toBeVisible();
    expect(mock).toHaveBeenCalledWith("orders", { action: "createReport", start, end });
  });

  it.each([
    { group: "locks", panel: "Lock trees", label: "Lock snapshot", more: "More lock snapshots",
      dimension: "db.lock_snapshot.id", first: "1780000000", later: "1779999990" },
    { group: "plans", panel: "Execution plans", label: "Execution plan", more: "More execution plans",
      dimension: "db.execution_plan.id", first: "plan-first", later: "plan-later" },
  ])("adds later $group to the current selection", async ({ group, panel, label, more, dimension, first, later }) => {
    mock.mockImplementation(async (_id, input) => {
      if (input.action === "overview") return overviewFor(input.start);
      if (input.action === "dimensions") {
        return input.nextToken
          ? { keys: [{ Dimensions: { [dimension]: first } }, { Dimensions: { [dimension]: later } }] }
          : { keys: [{ Dimensions: { [dimension]: first } }], nextToken: "second-page" };
      }
      if (input.action === "detail") return { Value: `Retrieved ${input.key}` };
    });

    const user = await openInsights();
    await user.click(screen.getByRole("button", { name: wait }));
    await user.click(screen.getByRole("button", { name: panel }));
    expect(await screen.findByRole("combobox", { name: label })).toHaveValue(first);
    await user.click(screen.getByRole("button", { name: more }));
    const select = screen.getByRole("combobox", { name: label });
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(2));
    expect(select).toHaveValue(first);
    await user.selectOptions(select, later);
    expect(await screen.findByText(`Retrieved ${later}`)).toBeVisible();
    const firstRequest = mock.mock.calls.find(([, input]) => input.action === "dimensions")?.[1];
    expect(mock).toHaveBeenCalledWith("orders", { ...firstRequest, action: "dimensions", group, nextToken: "second-page",
      filter: { wait } }, expect.any(AbortSignal));
  });

  it("refreshes an open diagnostic and its detail in the same custom time window", async () => {
    let refreshed = false;
    mock.mockImplementation(async (_id, input) => {
      if (input.action === "overview") return overviewFor(input.start);
      if (input.action === "dimensions") {
        const keys = [{ Dimensions: { "db.execution_plan.id": "first-plan" } }];
        if (refreshed) keys.push({ Dimensions: { "db.execution_plan.id": "new-plan" } });
        return { keys };
      }
      if (input.action === "detail") return { Value: refreshed ? "Refreshed detail" : "Initial detail" };
    });

    const user = await openInsights();
    await user.selectOptions(screen.getByLabelText("Time range"), "0");
    await user.click(screen.getByRole("button", { name: "Execution plans" }));
    expect(await screen.findByText("Initial detail")).toBeVisible();

    refreshed = true;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("option", { name: "new-plan" })).toBeVisible();
    expect(await screen.findByText("Refreshed detail")).toBeVisible();
    const discovery = mock.mock.calls.filter(([, input]) => input.action === "dimensions");
    expect(discovery).toHaveLength(2);
    expect(discovery[0][1]).toEqual(discovery[1][1]);
  });

  it("keeps the chart and open report visible while changing filters", async () => {
    let finishOverview: (() => void) | undefined;
    mock.mockImplementation(async (_id, input) => {
      if (input.action === "overview") {
        if (input.filter?.wait) {
          await new Promise<void>((resolve) => { finishOverview = resolve; });
        }
        return overviewFor(input.start);
      }
      if (input.action === "listReports") return { reports: [{
        AnalysisReportId: "report-1", StartTime: "2026-12-17T12:00:00Z", EndTime: "2026-12-17T12:15:00Z", Status: "SUCCEEDED",
      }] };
      if (input.action === "getReport") return {
        Status: "SUCCEEDED", Insights: [{ InsightId: "lock", Description: "Existing report finding" }],
      };
    });

    const user = await openInsights();
    await user.click(screen.getByText("Analysis reports"));
    await user.click(await screen.findByRole("button", { name: /to.*succeeded/ }));
    expect(await screen.findByText("Existing report finding")).toBeVisible();

    await user.click(screen.getByRole("button", { name: wait }));
    expect(await screen.findByText("Loading database telemetry…")).toBeVisible();
    expect(screen.getByRole("img", { name: /peak 1/i })).toBeVisible();
    expect(screen.getByText("Existing report finding")).toBeVisible();
    finishOverview?.();
    await waitFor(() => expect(screen.queryByText("Loading database telemetry…")).not.toBeInTheDocument());
    expect(screen.getByText("Existing report finding")).toBeVisible();
  });
});

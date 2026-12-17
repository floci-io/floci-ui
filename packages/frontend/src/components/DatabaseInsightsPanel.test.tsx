import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { databaseInsights } from "@/api/cloudProxyClient";
import { DatabaseInsightsPanel } from "./DatabaseInsightsPanel";

vi.mock("@/api/cloudProxyClient", () => ({ databaseInsights: vi.fn() }));

describe("Database Insights", () => {
  it("uses the selected chart window for blocked SQL, lock trees, plans and reports", async () => {
    const statement = "SELECT pg_advisory_xact_lock(54321)";
    const mock = vi.mocked(databaseInsights);
    mock.mockImplementation(async (_id, input) => {
      switch (input.action) {
        case "overview":
          return {
            monitoring: "ENABLED", period: 60, locks: true, plans: true,
            points: [{ Timestamp: input.start, Value: 1 }],
            sql: [{ Dimensions: { "db.sql.id": "digest", "db.sql.statement": statement }, Total: 1 }],
            waits: [{ Dimensions: { "db.wait_event.name": "Lock:advisory" }, Total: 1 }],
          };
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

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DatabaseInsightsPanel id="orders" reachable />
      </QueryClientProvider>,
    );
    await user.click(screen.getByText("Database Insights"));
    expect(await screen.findByText("Monitoring enabled")).toBeVisible();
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
});

import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {beforeEach, describe, expect, it, vi} from "vitest";

import {
  deleteDatabaseSnapshot,
  listDatabaseSnapshots,
  restoreDatabaseSnapshot,
} from "@/api/cloudProxyClient";
import {DatabaseSnapshotsPanel} from "@/components/DatabaseSnapshotsPanel";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import type {CloudResource, DatabaseSnapshot} from "@/types/resource";
import type {CapabilitySchema, DatabaseActionName} from "@/types/schema";

vi.mock("@/api/cloudProxyClient", () => ({
  createDatabaseSnapshot: vi.fn(),
  deleteDatabaseSnapshot: vi.fn(),
  listDatabaseSnapshots: vi.fn(),
  restoreDatabaseSnapshot: vi.fn(),
}));

const listSnapshots = vi.mocked(listDatabaseSnapshots);
const deleteSnapshot = vi.mocked(deleteDatabaseSnapshot);
const restoreSnapshot = vi.mocked(restoreDatabaseSnapshot);

const snapshot: DatabaseSnapshot = {
  id: "orders-db-snapshot-1",
  name: "orders-db-snapshot-1",
  instanceIdentifier: "orders-db",
  status: "available",
  engine: "postgres",
  version: "16.3",
  createdAt: "2026-12-16T10:00:00.000Z",
  metadata: {},
};

function capability(name: DatabaseActionName, enabled = true): CapabilitySchema<DatabaseActionName> {
  return {
    name,
    label: name,
    enabled,
    status: enabled ? "available" : "coming_soon",
    ...(enabled ? {} : {reason: `${name} is not available`}),
  };
}

function renderPanel(options: {deleteEnabled?: boolean; restoreEnabled?: boolean} = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <DatabaseSnapshotsPanel
        cloud="aws"
        instances={[] as CloudResource[]}
        listCapability={capability("listSnapshots")}
        createCapability={capability("createSnapshot")}
        deleteCapability={capability("deleteSnapshot", options.deleteEnabled ?? true)}
        restoreCapability={capability("restoreSnapshot", options.restoreEnabled ?? true)}
        runtimeReachable={true}
      />
    </QueryClientProvider>,
  );
}

describe("the database snapshots panel", () => {
  beforeEach(() => {
    listSnapshots.mockReset();
    deleteSnapshot.mockReset();
    restoreSnapshot.mockReset();
    listSnapshots.mockResolvedValue([snapshot]);
    setAccountId(DEFAULT_ACCOUNT_ID);
  });

  it("deletes a snapshot only after the confirmation", async () => {
    const user = userEvent.setup();
    deleteSnapshot.mockResolvedValue(undefined);
    renderPanel();

    await user.click(await screen.findByRole("button", {name: /^Delete$/}));
    expect(deleteSnapshot).not.toHaveBeenCalled();
    expect(screen.getByText(/Delete orders-db-snapshot-1\? This cannot be undone\./)).toBeTruthy();

    await user.click(screen.getByRole("button", {name: /^Delete$/}));

    await waitFor(() => expect(deleteSnapshot).toHaveBeenCalledTimes(1));
    expect(deleteSnapshot.mock.calls[0].slice(0, 2)).toEqual(["aws", "orders-db-snapshot-1"]);
  });

  it("restores a snapshot into a new instance with an optional class", async () => {
    const user = userEvent.setup();
    restoreSnapshot.mockResolvedValue({
      id: "orders-copy",
      name: "orders-copy",
      cloud: "aws",
      service: "database",
      type: "db-instance",
      region: null,
      createdAt: null,
      status: "creating",
      metadata: {},
    });
    renderPanel();

    await user.click(await screen.findByRole("button", {name: /Restore/}));
    const identifier = screen.getByLabelText(/New DB Instance Identifier/);
    expect((identifier as HTMLInputElement).value).toBe("orders-db-restored");
    await user.clear(identifier);
    await user.type(identifier, "orders-copy");
    await user.type(screen.getByLabelText(/DB Instance Class/), "db.t3.small");
    await user.click(screen.getByRole("button", {name: /Restore DB instance/}));

    await waitFor(() => expect(restoreSnapshot).toHaveBeenCalledTimes(1));
    expect(restoreSnapshot.mock.calls[0].slice(0, 3)).toEqual([
      "aws",
      "orders-db-snapshot-1",
      {instanceIdentifier: "orders-copy", instanceClass: "db.t3.small"},
    ]);
    expect(await screen.findByText(/Restoring orders-copy\./)).toBeTruthy();
  });

  it("disables the row actions the runtime does not offer", async () => {
    renderPanel({deleteEnabled: false, restoreEnabled: false});

    const restore = await screen.findByRole("button", {name: /Restore/});
    const remove = screen.getByRole("button", {name: /^Delete$/});
    expect((restore as HTMLButtonElement).disabled).toBe(true);
    expect(restore.getAttribute("title")).toBe("restoreSnapshot is not available");
    expect((remove as HTMLButtonElement).disabled).toBe(true);
  });
});

import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {beforeEach, describe, expect, it, vi} from "vitest";

import {purgeQueue} from "@/api/cloudProxyClient";
import {TaskQueuePanel} from "@/components/TaskQueuePanel";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({purgeQueue: vi.fn()}));

const purge = vi.mocked(purgeQueue);

const queue: CloudResource = {
  id: "emails",
  name: "emails",
  cloud: "gcp",
  service: "tasks",
  type: "queue",
  region: "us-central1",
  createdAt: null,
  status: "RUNNING",
  metadata: {},
};

function renderPanel(enabled = true) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskQueuePanel
        cloud="gcp"
        service="tasks"
        resource={queue}
        capability={{name: "purgeQueue", label: "Purge queue", enabled, status: enabled ? "available" : "coming_soon"}}
        runtimeReachable={true}
      />
    </QueryClientProvider>,
  );
}

describe("the task queue panel", () => {
  beforeEach(() => {
    purge.mockReset();
    purge.mockResolvedValue(undefined as never);
  });

  it("purges only after the confirmation", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", {name: /Purge queue/}));
    expect(purge).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", {name: /^Purge$/}));

    await waitFor(() => expect(purge).toHaveBeenCalledTimes(1));
    expect(purge.mock.calls[0].slice(0, 3)).toEqual(["gcp", "tasks", "emails"]);
    expect(await screen.findByText("Purged emails.")).toBeTruthy();
  });

  it("is disabled when the runtime does not offer it", () => {
    renderPanel(false);
    expect((screen.getByRole("button", {name: /Purge queue/}) as HTMLButtonElement).disabled).toBe(true);
  });
});

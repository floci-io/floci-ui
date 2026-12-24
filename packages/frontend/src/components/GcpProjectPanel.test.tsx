import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, describe, expect, test, vi} from "vitest";
import {recoverOrganizationResource} from "@/api/cloudProxyClient";
import {GcpProjectPanel} from "@/components/GcpProjectPanel";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  recoverOrganizationResource: vi.fn(),
}));

const pendingDeletion: CloudResource = {
  id: "demo-proj-689",
  name: "Demo 689",
  cloud: "gcp",
  service: "organizations",
  type: "project",
  region: null,
  createdAt: null,
  status: "DELETE_REQUESTED",
  metadata: {},
};

afterEach(() => {
  vi.clearAllMocks();
  setAccountId(DEFAULT_ACCOUNT_ID);
});

describe("GcpProjectPanel", () => {
  test("recovers a project pending deletion and reports it", async () => {
    vi.mocked(recoverOrganizationResource).mockResolvedValue({...pendingDeletion, status: "ACTIVE"});
    const onRecovered = vi.fn();
    render(<GcpProjectPanel resource={pendingDeletion} runtimeReachable onRecovered={onRecovered}/>);

    await userEvent.setup().click(screen.getByRole("button", {name: /recover/i}));

    await waitFor(() => expect(onRecovered).toHaveBeenCalledTimes(1));
    expect(recoverOrganizationResource).toHaveBeenCalledWith("gcp", pendingDeletion.id, expect.any(AbortSignal));
  });

  test("shows the runtime refusal and does not report a change", async () => {
    vi.mocked(recoverOrganizationResource).mockRejectedValue(new Error("Project demo-proj-689 is ACTIVE."));
    const onRecovered = vi.fn();
    render(<GcpProjectPanel resource={pendingDeletion} runtimeReachable onRecovered={onRecovered}/>);

    await userEvent.setup().click(screen.getByRole("button", {name: /recover/i}));

    expect(await screen.findByText("Project demo-proj-689 is ACTIVE.")).toBeVisible();
    expect(onRecovered).not.toHaveBeenCalled();
  });

  test("disables Recover while the runtime is unreachable", () => {
    render(<GcpProjectPanel resource={pendingDeletion} runtimeReachable={false} onRecovered={vi.fn()}/>);
    expect(screen.getByRole("button", {name: /recover/i})).toBeDisabled();
  });

  test.each([
    ["an active project", {...pendingDeletion, status: "ACTIVE"}],
    ["another cloud", {...pendingDeletion, cloud: "azure" as const}],
    ["no selection", undefined],
  ])("offers nothing for %s", (_label, resource) => {
    const {container} = render(<GcpProjectPanel resource={resource} runtimeReachable onRecovered={vi.fn()}/>);
    expect(container).toBeEmptyDOMElement();
  });
});

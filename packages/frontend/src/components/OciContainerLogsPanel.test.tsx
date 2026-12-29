import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {afterEach, describe, expect, test, vi} from "vitest";
import {listChildCollections, listCollectionItems} from "@/api/cloudProxyClient";
import {OciContainerLogsPanel} from "@/components/OciContainerLogsPanel";
import type {ChildCollection, ChildItem, CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  listChildCollections: vi.fn(),
  listCollectionItems: vi.fn(),
}));

const instance: CloudResource = {
  id: "ocid1.computecontainerinstance.oc1.iad.web", name: "web", cloud: "oci", service: "containers", type: "instance",
  region: "us-ashburn-1", createdAt: null, status: "ACTIVE", metadata: {},
};

const container = (id: string, name: string): ChildCollection => ({
  id, name, parentId: instance.id, createdAt: null, metadata: {state: "ACTIVE", image: `${name}:1`},
});

const line = (index: number, message: string): ChildItem => ({
  id: String(index), collectionId: "c1", timestamp: null, body: {message}, metadata: {},
});

function renderPanel(resource: CloudResource | undefined = instance) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <OciContainerLogsPanel resource={resource} runtimeReachable={true}/>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("OciContainerLogsPanel", () => {
  test("renders nothing for another cloud or service", () => {
    const {container: root} = renderPanel({...instance, cloud: "aws"});
    expect(root).toBeEmptyDOMElement();
    expect(vi.mocked(listChildCollections)).not.toHaveBeenCalled();
  });

  test("shows an empty state when the instance has no containers", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [], nextCursor: null});
    renderPanel();
    expect(await screen.findByText("No containers")).toBeInTheDocument();
    expect(vi.mocked(listCollectionItems)).not.toHaveBeenCalled();
  });

  test("reads the log of the first container", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [container("c1", "nginx")], nextCursor: null});
    vi.mocked(listCollectionItems).mockResolvedValue({items: [line(0, "ready"), line(1, "listening")], nextCursor: null});
    renderPanel();

    const log = await screen.findByLabelText("Container log");
    expect(log).toHaveTextContent("ready");
    expect(log).toHaveTextContent("listening");
    expect(vi.mocked(listCollectionItems)).toHaveBeenCalledWith("oci", "containers", instance.id, "c1", undefined, expect.anything());
  });

  test("says so when a container has written nothing", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [container("c1", "nginx")], nextCursor: null});
    vi.mocked(listCollectionItems).mockResolvedValue({items: [], nextCursor: null});
    renderPanel();
    expect(await screen.findByText("No log output")).toBeInTheDocument();
  });

  test("switches container and rereads on refresh", async () => {
    const user = userEvent.setup();
    vi.mocked(listChildCollections).mockResolvedValue({items: [container("c1", "nginx"), container("c2", "sidecar")], nextCursor: null});
    vi.mocked(listCollectionItems).mockImplementation(async (_cloud, _service, _id, containerId) => ({
      items: [line(0, containerId === "c2" ? "sidecar up" : "nginx up")], nextCursor: null,
    }));
    renderPanel();

    expect(await screen.findByLabelText("Container log")).toHaveTextContent("nginx up");
    await user.selectOptions(screen.getByLabelText("Container"), "c2");
    await waitFor(() => expect(screen.getByLabelText("Container log")).toHaveTextContent("sidecar up"));

    vi.mocked(listCollectionItems).mockClear();
    await user.click(screen.getByRole("button", {name: /Refresh logs/}));
    await waitFor(() => expect(vi.mocked(listCollectionItems)).toHaveBeenCalledTimes(1));
  });

  test("reads the containers again when the instance state changes", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [container("c1", "nginx")], nextCursor: null});
    vi.mocked(listCollectionItems).mockResolvedValue({items: [], nextCursor: null});
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const view = (resource: CloudResource) => (
      <QueryClientProvider client={client}><OciContainerLogsPanel resource={resource} runtimeReachable={true}/></QueryClientProvider>
    );
    const {rerender} = render(view({...instance, status: "UPDATING"}));
    await screen.findByLabelText("Container");
    expect(vi.mocked(listChildCollections)).toHaveBeenCalledTimes(1);

    rerender(view({...instance, status: "INACTIVE"}));
    await waitFor(() => expect(vi.mocked(listChildCollections)).toHaveBeenCalledTimes(2));
  });

  test("shows the runtime error when the log cannot be read", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [container("c1", "nginx")], nextCursor: null});
    vi.mocked(listCollectionItems).mockRejectedValue(new Error("Container not found"));
    renderPanel();
    expect(await screen.findByRole("alert")).toHaveTextContent("Container not found");
  });
});

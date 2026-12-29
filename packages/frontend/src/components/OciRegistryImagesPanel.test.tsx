import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {afterEach, describe, expect, test, vi} from "vitest";
import {deleteChildCollection, deleteCollectionItem, listChildCollections} from "@/api/cloudProxyClient";
import {OciRegistryImagesPanel} from "@/components/OciRegistryImagesPanel";
import type {ChildCollection, CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  deleteChildCollection: vi.fn(),
  deleteCollectionItem: vi.fn(),
  listChildCollections: vi.fn(),
}));

const repository: CloudResource = {
  id: "ocid1.containerrepo.oc1.iad.app", name: "demo/app", cloud: "oci", service: "registry", type: "repository",
  region: "us-ashburn-1", createdAt: null, metadata: {},
};

const image: ChildCollection = {
  id: "ocid1.containerimage.oc1.iad.0.abc", name: "demo/app:v2", parentId: repository.id, createdAt: null,
  metadata: {digest: "sha256:d10b", versions: ["v2", "v1"], layerCount: 1, layersSizeInBytes: 4092319},
};

function renderPanel(resource: CloudResource | undefined = repository, onChanged?: () => void) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <OciRegistryImagesPanel resource={resource} runtimeReachable={true} onChanged={onChanged}/>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("OciRegistryImagesPanel", () => {
  test("renders nothing for another cloud or service", () => {
    const {container} = renderPanel({...repository, cloud: "aws"});
    expect(container).toBeEmptyDOMElement();
    expect(vi.mocked(listChildCollections)).not.toHaveBeenCalled();
  });

  test("shows an empty state when the repository has no images", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [], nextCursor: null});
    renderPanel();
    expect(await screen.findByText("No images")).toBeInTheDocument();
    expect(vi.mocked(listChildCollections)).toHaveBeenCalledWith("oci", "registry", repository.id, undefined, expect.anything());
  });

  test("lists images with their versions, layers and size", async () => {
    vi.mocked(listChildCollections).mockResolvedValue({items: [image], nextCursor: null});
    renderPanel();
    expect(await screen.findByText("demo/app:v2")).toBeInTheDocument();
    expect(screen.getByText("sha256:d10b")).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "Remove version v1"})).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText(/MB/)).toBeInTheDocument();
  });

  test("removes a version and refreshes", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(listChildCollections).mockResolvedValue({items: [image], nextCursor: null});
    vi.mocked(deleteCollectionItem).mockResolvedValue(undefined);
    renderPanel(repository, onChanged);

    await user.click(await screen.findByRole("button", {name: "Remove version v1"}));

    await waitFor(() => expect(vi.mocked(deleteCollectionItem)).toHaveBeenCalledWith("oci", "registry", repository.id, image.id, "v1"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  test("deletes an image", async () => {
    const user = userEvent.setup();
    vi.mocked(listChildCollections).mockResolvedValue({items: [image], nextCursor: null});
    vi.mocked(deleteChildCollection).mockResolvedValue(undefined);
    renderPanel();

    await user.click(await screen.findByRole("button", {name: "Delete image demo/app:v2"}));

    await waitFor(() => expect(vi.mocked(deleteChildCollection)).toHaveBeenCalledWith("oci", "registry", repository.id, image.id));
  });

  test("loads the next page of images on request", async () => {
    const user = userEvent.setup();
    const second: ChildCollection = {...image, id: "ocid1.containerimage.oc1.iad.0.def", name: "demo/app:v9"};
    vi.mocked(listChildCollections).mockImplementation(async (_cloud, _service, _id, cursor) =>
      cursor ? {items: [second], nextCursor: null} : {items: [image], nextCursor: "p2"});
    renderPanel();

    expect(await screen.findByText("demo/app:v2")).toBeInTheDocument();
    expect(screen.queryByText("demo/app:v9")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: /Load more images/}));

    expect(await screen.findByText("demo/app:v9")).toBeInTheDocument();
    expect(screen.getByText("demo/app:v2")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name: /Load more images/})).not.toBeInTheDocument();
  });

  test("a later success clears the error of the earlier failed action", async () => {
    const user = userEvent.setup();
    vi.mocked(listChildCollections).mockResolvedValue({items: [image], nextCursor: null});
    vi.mocked(deleteChildCollection).mockRejectedValue(new Error("registry down"));
    vi.mocked(deleteCollectionItem).mockResolvedValue(undefined);
    renderPanel();

    await user.click(await screen.findByRole("button", {name: "Delete image demo/app:v2"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("registry down");
    await user.click(screen.getByRole("button", {name: "Remove version v1"}));

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  test("shows the runtime error when a delete fails", async () => {
    const user = userEvent.setup();
    vi.mocked(listChildCollections).mockResolvedValue({items: [image], nextCursor: null});
    vi.mocked(deleteChildCollection).mockRejectedValue(new Error("ExternalServerUnreachable: registry down"));
    renderPanel();

    await user.click(await screen.findByRole("button", {name: "Delete image demo/app:v2"}));

    expect(await screen.findByRole("alert")).toHaveTextContent("registry down");
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InvalidateQueryFilters } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  copyStorageObject,
  createCloudResource,
  deleteCloudResource,
  deleteStorageObject,
  emptyStorageBucket,
  getCloudResource,
  getServiceSchema,
  listCloudResources,
  listStorageObjects,
  updateCloudResource,
  uploadStorageObject,
} from "@/api/cloudProxyClient";
import { DynamicResourceView } from "@/components/DynamicResourceView";
import { DEFAULT_ACCOUNT_ID, setAccountId } from "@/lib/accountStore";
import { setRegion } from "@/lib/regionStore";
import type { CloudStatus } from "@/types/cloud";
import type { CloudResource } from "@/types/resource";
import type { ServiceSchema } from "@/types/schema";

vi.mock("@/api/cloudProxyClient", () => ({
  clearEmailInbox: vi.fn(),
  createCloudResource: vi.fn(),
  copyStorageObject: vi.fn(),
  deleteCloudResource: vi.fn(),
  deleteStorageObject: vi.fn(),
  emptyStorageBucket: vi.fn(),
  getCloudResource: vi.fn(),
  getServiceSchema: vi.fn(),
  listCloudResources: vi.fn(),
  listStorageObjects: vi.fn(),
  purgeDeletedSecretResource: vi.fn(),
  purgeDeletedKmsResource: vi.fn(),
  recoverCertificateResource: vi.fn(),
  purgeDeletedCertificateResource: vi.fn(),
  recoverKmsResource: vi.fn(),
  recoverSecretResource: vi.fn(),
  storageObjectDownloadUrl: vi.fn(() => "#"),
  updateCloudResource: vi.fn(),
  updateCloudResourceTags: vi.fn(),
  uploadStorageObject: vi.fn(),
}));

const schema: ServiceSchema = {
  cloud: "aws",
  service: "cognito",
  displayName: "Cognito User Pools",
  fields: [],
  filters: [],
  actions: ["list", "inspect"],
  columns: [{ name: "name", label: "Name" }],
};

const summary: CloudResource = {
  id: "pool-1",
  name: "pool-a",
  cloud: "aws",
  service: "cognito",
  type: "user-pool",
  region: "us-east-1",
  createdAt: null,
  metadata: {},
};

const detail: CloudResource = {
  ...summary,
  metadata: {
    arn: "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
    deletionProtection: "ACTIVE",
    userCount: 3,
  },
};

const cloudStatus: CloudStatus = {
  cloud: "aws",
  adapterRegistered: true,
  runtime: "reachable",
  endpoint: "http://localhost:4566",
  checkedAt: "2026-09-26T00:00:00Z",
  error: null,
};

describe("DynamicResourceView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    setRegion(null);
    vi.mocked(getServiceSchema).mockResolvedValue(schema);
    vi.mocked(listCloudResources).mockResolvedValue([summary]);
    vi.mocked(getCloudResource).mockResolvedValue(detail);
  });

  it("names the service in the inspector the way the nav does", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          serviceDisplayName="Cognito"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("pool-a"));
    const label = await screen.findByText("Service", { selector: ".metric-label" });
    expect(label.nextElementSibling).toHaveTextContent(/^Cognito$/);
    expect(screen.queryByText(schema.displayName, { selector: ".metric-value" })).not.toBeInTheDocument();
  });

  it("keys the list by region next to the account, keeping each region's copy, and drops the inspected details", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("pool-a"));
    expect(
      await screen.findByText("arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1"),
    ).toBeInTheDocument();
    const listKey = (region: string | null) =>
      ["cloud-resources", DEFAULT_ACCOUNT_ID, region, "aws", "cognito", "", {}];
    expect(queryClient.getQueryData(listKey(null))).toEqual([summary]);

    vi.mocked(listCloudResources).mockResolvedValue([{ ...summary, id: "pool-eu", name: "pool-eu" }]);
    act(() => {
      setRegion("eu-west-1");
    });

    expect(await screen.findByText("pool-eu")).toBeInTheDocument();
    expect(
      screen.queryByText("arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1"),
    ).not.toBeInTheDocument();
    expect(queryClient.getQueryData(listKey("eu-west-1"))).toEqual([
      { ...summary, id: "pool-eu", name: "pool-eu" },
    ]);
    // The default region's copy is kept, so switching back shows it without a refetch first.
    expect(queryClient.getQueryData(listKey(null))).toEqual([summary]);
    act(() => {
      setRegion(null);
    });
  });

  it("loads resource details before inspecting a selected list row", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("1 resource")).toBeInTheDocument();
    await user.click(await screen.findByText("pool-a"));

    await waitFor(() =>
      expect(getCloudResource).toHaveBeenCalledWith(
        "aws",
        "cognito",
        "pool-1",
        expect.any(AbortSignal),
      ),
    );
    expect(
      await screen.findByText(
        "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
      ),
    ).toBeInTheDocument();
  });

  it("opens the resource another page linked to once it is listed", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const shown = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
          requestedResourceId="pool-1"
          onRequestedResourceShown={shown}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(getCloudResource).toHaveBeenCalledWith("aws", "cognito", "pool-1", expect.any(AbortSignal)),
    );
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("opens a linked resource whose list is already cached when arriving from another service", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const shown = vi.fn();
    const view = (service: "cognito" | "sqs", requested?: string) => (
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service={service}
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
          requestedResourceId={requested}
          onRequestedResourceShown={shown}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view("cognito"));
    await screen.findByText("pool-a");
    rerender(view("sqs"));
    await waitFor(() => expect(vi.mocked(listCloudResources).mock.calls.some((call) => call[1] === "sqs")).toBe(true));
    vi.mocked(getCloudResource).mockClear();

    rerender(view("cognito", "pool-1"));

    await waitFor(() =>
      expect(getCloudResource).toHaveBeenCalledWith("aws", "cognito", "pool-1", expect.any(AbortSignal)),
    );
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("opens a linked log group on the Log groups tab even if Logs Insights was left open", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    const view = (service: "logs" | "sqs", requested?: string) => (
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service={service}
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
          requestedResourceId={requested}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view("logs"));
    await user.click(await screen.findByRole("button", { name: "Logs Insights" }));
    rerender(view("sqs"));

    rerender(view("logs", "pool-1"));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Log groups" })).toHaveClass("active"),
    );
  });

  it("refreshes the selected resource details with the resource list", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    const refreshedDetail: CloudResource = {
      ...detail,
      metadata: {
        ...detail.metadata,
        arn: "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1-refreshed",
        userCount: 4,
      },
    };
    let resolveRefresh: (resource: CloudResource) => void = () => undefined;
    const refreshResult = new Promise<CloudResource>((resolve) => {
      resolveRefresh = resolve;
    });
    vi.mocked(getCloudResource)
      .mockResolvedValueOnce(detail)
      .mockImplementationOnce(() => refreshResult);

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("pool-a"));
    expect(
      await screen.findByText(
        "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(getCloudResource).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByText(
        "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
      ),
    ).not.toBeInTheDocument();

    resolveRefresh(refreshedDetail);
    expect(
      await screen.findByText(
        "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1-refreshed",
      ),
    ).toBeInTheDocument();
  });

  it("does not retain inspected details after switching AWS accounts", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cognito"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("pool-a"));
    expect(
      await screen.findByText(
        "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
      ),
    ).toBeInTheDocument();

    act(() => {
      setAccountId("111111111111");
    });

    await waitFor(() =>
      expect(
        screen.queryByText(
          "arn:aws:cognito-idp:us-east-1:000000000000:userpool/pool-1",
        ),
      ).not.toBeInTheDocument(),
    );
  });

  it("opens the edit modal with prefilled values and submits updates", async () => {
    const updateSchema: ServiceSchema = {
      cloud: "aws",
      service: "messaging",
      displayName: "AWS SQS",
      fields: [],
      filters: [],
      actions: ["list", "update", "inspect"],
      columns: [{ name: "name", label: "Name" }],
      updateFields: [
        {
          name: "visibilityTimeout",
          label: "Visibility timeout",
          type: "text",
          required: false,
          valuePath: "metadata.visibilityTimeout",
          validation: {
            pattern: "^(0|[1-9][0-9]{0,3}|[1-3][0-9]{4}|4[0-2][0-9]{3}|43[01][0-9]{2}|43200)$",
            message: "Use a whole number of seconds between 0 and 43200.",
          },
        },
      ],
    };

    const sqsSummary: CloudResource = {
      id: "orders-queue",
      name: "orders-queue",
      cloud: "aws",
      service: "messaging",
      type: "queue",
      region: "us-east-1",
      createdAt: null,
      metadata: {
        visibilityTimeout: "30",
      },
    };

    vi.mocked(getServiceSchema).mockResolvedValue(updateSchema);
    vi.mocked(listCloudResources).mockResolvedValue([sqsSummary]);
    vi.mocked(updateCloudResource).mockResolvedValue({
      ...sqsSummary,
      metadata: { visibilityTimeout: "60" },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="messaging"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const editButton = await screen.findByRole("button", { name: "Edit orders-queue" });
    await user.click(editButton);

    expect(await screen.findByRole("heading", { name: "Edit AWS SQS: orders-queue" })).toBeInTheDocument();
    const input = screen.getByLabelText(/Visibility timeout/i) as HTMLInputElement;
    expect(input.value).toBe("30");

    await user.clear(input);
    await user.type(input, "60");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updateCloudResource).toHaveBeenCalledWith("aws", "messaging", "orders-queue", {
        visibilityTimeout: "60",
      }),
    );
  });
});

const ACCOUNT_A = "111111111111";
const ACCOUNT_B = "222222222222";

const awsStorageSchema: ServiceSchema = {
  cloud: "aws",
  service: "storage",
  displayName: "S3 Storage",
  fields: [],
  filters: [],
  actions: ["list", "create", "delete", "inspect"],
  columns: [{ name: "name", label: "Name" }],
  capabilities: {
    resourceActions: [
      { name: "list", label: "List resources", enabled: true, status: "available", runtimeRequired: true },
      { name: "delete", label: "Delete resource", enabled: true, status: "available", runtimeRequired: true },
      { name: "inspect", label: "Inspect resource", enabled: true, status: "available", runtimeRequired: false },
      { name: "emptyBucket", label: "Empty bucket", enabled: true, status: "available", runtimeRequired: true },
    ],
    objectActions: [
      { name: "list", label: "List objects", enabled: true, status: "available", runtimeRequired: true },
      { name: "upload", label: "Upload object", enabled: true, status: "available", runtimeRequired: true },
    ],
  },
};

function storageBucket(id: string, cloud: "aws" | "azure" = "aws"): CloudResource {
  return {
    id,
    name: id,
    cloud,
    service: "storage",
    type: "bucket",
    region: null,
    createdAt: null,
    metadata: {},
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function renderStorage(options: { cloud?: "aws" | "azure"; status?: CloudStatus } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const view = (status: CloudStatus) => (
    <QueryClientProvider client={queryClient}>
      <DynamicResourceView
        cloud={options.cloud ?? "aws"}
        service="storage"
        serviceAvailability="available"
        cloudStatus={status}
        onOpenInfo={vi.fn()}
      />
    </QueryClientProvider>
  );
  const rendered = render(view(options.status ?? cloudStatus));
  return {
    invalidate,
    rerenderWithStatus: (status: CloudStatus) => rendered.rerender(view(status)),
  };
}

function invalidatedKeys(invalidate: { mock: { calls: unknown[][] } }): unknown[][] {
  return invalidate.mock.calls
    .map(([filters]) => (filters as { queryKey?: unknown[] } | undefined)?.queryKey)
    .filter((key): key is unknown[] => Array.isArray(key));
}

async function openEmptyDialog(user: ReturnType<typeof userEvent.setup>, bucket = "logs") {
  await user.click(await screen.findByText(bucket));
  await user.click(screen.getByRole("button", { name: "Empty bucket" }));
  return screen.findByRole("dialog");
}

describe("DynamicResourceView GCP compute", () => {
  const gcpSchema: ServiceSchema = {
    cloud: "gcp",
    service: "compute",
    displayName: "Google Compute Engine",
    fields: [],
    filters: [],
    actions: ["list", "inspect", "delete"],
    columns: [{ name: "name", label: "Name" }],
    notice: "Instances are records and run no guest operating system.",
  };
  const gcpCloudStatus: CloudStatus = { ...cloudStatus, cloud: "gcp" };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(gcpSchema);
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "z/vm1", name: "vm1", cloud: "gcp", service: "compute", type: "instance" },
      { ...summary, id: "disk:z/d1", name: "d1", cloud: "gcp", service: "compute", type: "disk", unavailableActions: { delete: "Disks are read-only." } },
    ]);
  });

  it("shows the schema notice and offers delete for instances but not disks", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="gcp"
          service="compute"
          serviceAvailability="available"
          cloudStatus={gcpCloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Instances are records and run no guest operating system.")).toBeInTheDocument();
    const instanceRow = (await screen.findByText("vm1")).closest("tr")!;
    const diskRow = (await screen.findByText("d1")).closest("tr")!;
    expect(within(instanceRow).queryByRole("button", { name: /delete/i })).not.toBeNull();
    expect(within(diskRow).queryByRole("button", { name: /delete/i })).toBeNull();
  });
});

describe("DynamicResourceView AWS compute", () => {
  const computeSchema: ServiceSchema = {
    cloud: "aws",
    service: "compute",
    displayName: "EC2 Compute",
    fields: [],
    filters: [],
    actions: ["list", "inspect", "delete"],
    columns: [{ name: "name", label: "Name" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(computeSchema);
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "ami-0abcdef1234567891", name: "al2023-ami", cloud: "aws", service: "compute", type: "image" },
    ]);
  });

  it("shows why a resource could not be deleted, instead of failing silently", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteCloudResource).mockRejectedValue(
      new Error("Not authorized for images: [ami-0abcdef1234567891] (access_denied)"),
    );

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DynamicResourceView
          cloud="aws"
          service="compute"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Delete al2023-ami" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(
      await screen.findByText(/Could not delete al2023-ami: .*Not authorized for images/),
    ).toBeInTheDocument();
  });

  it("refreshes the account the delete was made in", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(deleteCloudResource).mockReturnValue(gate.promise);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidated: unknown[][] = [];
    const original = queryClient.invalidateQueries.bind(queryClient);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    spy.mockImplementation(((filters: InvalidateQueryFilters) => {
      invalidated.push(filters.queryKey as unknown[]);
      return original(filters);
    }) as typeof queryClient.invalidateQueries);

    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="compute"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Delete al2023-ami" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    // The account is switched while the delete is in flight, so the refresh
    // that follows the delete must name the account the delete was made in.
    setAccountId("111122223333");
    gate.resolve();

    await waitFor(() => {
      const listKeys = invalidated.filter(
        (key) => Array.isArray(key) && key[0] === "cloud-resources",
      );
      expect(listKeys.length).toBeGreaterThan(0);
      for (const key of listKeys) {
        expect(key[1]).toBe(DEFAULT_ACCOUNT_ID);
      }
    });
  });

  it("hides a late delete refusal from the page the user navigated to", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(deleteCloudResource).mockReturnValue(gate.promise);

    const rendered = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DynamicResourceView
          cloud="aws"
          service="compute"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Delete al2023-ami" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    // The request is still in flight when the user moves to another service.
    // The view is reused across services, so the refusal must not hang under
    // serverless' table once it lands.
    rendered.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DynamicResourceView
          cloud="aws"
          service="serverless"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await act(async () =>
      gate.reject(new Error("Not authorized for images: [ami-0abcdef1234567891] (access_denied)")),
    );
    // The row button re-enabling means the failure has settled; only then is
    // the banner's absence a meaningful assertion.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete al2023-ami" })).toBeEnabled(),
    );
    expect(screen.queryByText(/Could not delete al2023-ami/)).not.toBeInTheDocument();

    // Navigation resets per-service state, so returning does not resurrect it.
    rendered.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DynamicResourceView
          cloud="aws"
          service="compute"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.queryByText(/Could not delete al2023-ami/)).not.toBeInTheDocument(),
    );
  });
});

describe("DynamicResourceView AWS Athena", () => {
  const athenaSchema: ServiceSchema = {
    cloud: "aws",
    service: "analytics",
    displayName: "Athena",
    fields: [],
    filters: [],
    actions: ["list", "inspect", "delete"],
    columns: [{ name: "name", label: "Name" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(ACCOUNT_A);
  });

  it("keeps delete off queries and primary even while an Empty bucket request is pending", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ deleted: number }>();
    vi.mocked(emptyStorageBucket).mockReturnValue(pending.promise);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) => storageBucket(id));
    vi.mocked(listStorageObjects).mockResolvedValue({ prefix: "", objects: [] });
    vi.mocked(getServiceSchema).mockImplementation(async (_cloud, service) =>
      service === "analytics" ? athenaSchema : awsStorageSchema,
    );
    vi.mocked(listCloudResources).mockImplementation(async (_cloud, service) =>
      service === "analytics"
        ? [
            { ...summary, id: "workgroup:primary", name: "primary", service: "analytics", type: "athena-workgroup", unavailableActions: { delete: "The primary workgroup cannot be deleted." } },
            { ...summary, id: "workgroup:etl", name: "etl", service: "analytics", type: "athena-workgroup" },
            { ...summary, id: "query:q1", name: "SELECT 1", service: "analytics", type: "athena-query", unavailableActions: { delete: "Queries are history." } },
          ]
        : [storageBucket("logs")],
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (service: string) => (
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service={service}
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>
    );
    const rendered = render(view("storage"));

    await openEmptyDialog(user);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Empty bucket" }));
    await waitFor(() => expect(emptyStorageBucket).toHaveBeenCalled());

    rendered.rerender(view("analytics"));

    const etlRow = (await screen.findByText("etl")).closest("tr")!;
    const primaryRow = (await screen.findByText("primary")).closest("tr")!;
    const queryRow = (await screen.findByText("SELECT 1")).closest("tr")!;
    expect(within(etlRow).queryByRole("button", { name: /delete/i })).not.toBeNull();
    expect(within(primaryRow).queryByRole("button", { name: /delete/i })).toBeNull();
    expect(within(queryRow).queryByRole("button", { name: /delete/i })).toBeNull();
    pending.resolve({ deleted: 0 });
  });
});

describe("DynamicResourceView AWS CodeBuild", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(ACCOUNT_A);
  });

  it("offers delete on projects only, since builds cannot be deleted", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud: "aws",
      service: "cicd",
      displayName: "AWS CodeBuild",
      fields: [],
      filters: [],
      actions: ["list", "inspect", "delete"],
      columns: [{ name: "name", label: "Name" }],
    });
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "project:web", name: "web", service: "cicd", type: "project" },
      { ...summary, id: "build:web:1", name: "web:1", service: "cicd", type: "build", unavailableActions: { delete: "Builds cannot be deleted." } },
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="cicd"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const projectRow = (await screen.findByText("web")).closest("tr")!;
    const buildRow = (await screen.findByText("web:1")).closest("tr")!;
    expect(within(projectRow).queryByRole("button", { name: /delete/i })).not.toBeNull();
    expect(within(buildRow).queryByRole("button", { name: /delete/i })).toBeNull();
  });
});

describe("DynamicResourceView AWS KMS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(ACCOUNT_A);
  });

  it("offers delete on customer managed keys only, since AWS managed keys cannot be deleted", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud: "aws",
      service: "kms",
      displayName: "AWS KMS",
      fields: [],
      filters: [],
      actions: ["list", "inspect", "delete"],
      columns: [{ name: "name", label: "Key ID" }],
    });
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "customer-key", name: "customer-key", service: "kms", type: "key", metadata: { keyManager: "CUSTOMER" } },
      { ...summary, id: "aws-key", name: "aws-key", service: "kms", type: "key", unavailableActions: { delete: "An AWS managed key cannot be scheduled for deletion.", updateTags: "An AWS managed key cannot be tagged." }, metadata: { keyManager: "AWS" } },
      { ...summary, id: "pending-key", name: "pending-key", service: "kms", type: "key", status: "PendingDeletion", unavailableActions: { delete: "The key is already scheduled for deletion.", updateTags: "The key is pending deletion." }, metadata: { keyManager: "CUSTOMER" } },
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="kms"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const customerRow = (await screen.findByText("customer-key")).closest("tr")!;
    const awsRow = (await screen.findByText("aws-key")).closest("tr")!;
    expect(within(customerRow).queryByRole("button", { name: /delete/i })).not.toBeNull();
    expect(within(awsRow).queryByRole("button", { name: /delete/i })).toBeNull();
    const pendingRow = (await screen.findByText("pending-key")).closest("tr")!;
    expect(within(pendingRow).queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("offers the tag editor on customer managed keys only, and none pending deletion, since KMS refuses to tag either", async () => {
    const user = userEvent.setup();
    const customerKey: CloudResource = { ...summary, id: "customer-key", name: "customer-key", service: "kms", type: "key", metadata: { keyManager: "CUSTOMER" } };
    const awsKey: CloudResource = { ...summary, id: "aws-key", name: "aws-key", service: "kms", type: "key", unavailableActions: { delete: "An AWS managed key cannot be scheduled for deletion.", updateTags: "An AWS managed key cannot be tagged." }, metadata: { keyManager: "AWS" } };
    const pendingKey: CloudResource = { ...summary, id: "pending-key", name: "pending-key", service: "kms", type: "key", status: "PendingDeletion", unavailableActions: { delete: "The key is already scheduled for deletion.", updateTags: "The key is pending deletion." }, metadata: { keyManager: "CUSTOMER" } };
    const keys = [customerKey, awsKey, pendingKey];
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud: "aws",
      service: "kms",
      displayName: "AWS KMS",
      fields: [],
      filters: [],
      actions: ["list", "inspect"],
      columns: [{ name: "name", label: "Key ID" }],
      capabilities: {
        resourceActions: [
          { name: "list", label: "List keys", enabled: true, status: "available" },
          { name: "inspect", label: "Inspect key", enabled: true, status: "available" },
          { name: "updateTags", label: "Edit tags", enabled: true, status: "available" },
        ],
      },
    });
    vi.mocked(listCloudResources).mockResolvedValue(keys);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) => keys.find((key) => key.id === id) ?? customerKey);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="kms"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("customer-key"));
    expect(await screen.findByRole("button", { name: /Edit tags/ })).toBeDefined();

    await user.click(screen.getByText("aws-key"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Edit tags/ })).toBeNull());

    await user.click(screen.getByText("customer-key"));
    expect(await screen.findByRole("button", { name: /Edit tags/ })).toBeDefined();

    await user.click(screen.getByText("pending-key"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Edit tags/ })).toBeNull());
  });
});

describe("DynamicResourceView Empty bucket", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(ACCOUNT_A);
    vi.mocked(getServiceSchema).mockResolvedValue(awsStorageSchema);
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("logs"), storageBucket("assets")]);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) => storageBucket(id));
    vi.mocked(listStorageObjects).mockResolvedValue({ prefix: "", objects: [] });
  });

  it("asks for confirmation, can be cancelled, and empties the confirmed bucket", async () => {
    const user = userEvent.setup();
    vi.mocked(emptyStorageBucket).mockResolvedValue({ deleted: 4 });
    const { invalidate } = renderStorage();

    let dialog = await openEmptyDialog(user);
    expect(within(dialog).getByText(/permanently deletes every object, every object version/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emptyStorageBucket).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Empty bucket" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Empty bucket" }));

    expect(await screen.findByText(/Emptied logs: permanently deleted 4/)).toBeInTheDocument();
    expect(emptyStorageBucket).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT_A, region: null }), "aws", "logs");
    expect(deleteCloudResource).not.toHaveBeenCalled();
    const keys = invalidatedKeys(invalidate);
    expect(keys).toContainEqual(["storage-objects", ACCOUNT_A, null, "aws", "logs"]);
    expect(keys).toContainEqual(["cloud-resource", ACCOUNT_A, null, "aws", "storage", "logs"]);
    expect(keys).toContainEqual(["cloud-resources", ACCOUNT_A, null, "aws", "storage"]);
  });

  it("is not offered where the schema does not advertise it", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue({
      ...awsStorageSchema,
      cloud: "azure",
      capabilities: {
        ...awsStorageSchema.capabilities,
        resourceActions: awsStorageSchema.capabilities!.resourceActions!.filter(
          (action) => (typeof action === "string" ? action : action.name) !== "emptyBucket",
        ),
      },
    });
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("logs", "azure")]);
    const user = userEvent.setup();
    renderStorage({ cloud: "azure" });

    await user.click(await screen.findByText("logs"));

    expect(screen.queryByRole("button", { name: "Empty bucket" })).not.toBeInTheDocument();
  });

  it("is disabled when the runtime goes down", async () => {
    const user = userEvent.setup();
    const { rerenderWithStatus } = renderStorage();
    await user.click(await screen.findByText("logs"));
    expect(screen.getByRole("button", { name: "Empty bucket" })).toBeEnabled();

    rerenderWithStatus({ ...cloudStatus, runtime: "unavailable" });

    const button = screen.getByRole("button", { name: "Empty bucket" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Start the selected runtime before using this action.");
  });

  it("drops a confirmation once another account is selected", async () => {
    const user = userEvent.setup();
    renderStorage();
    await openEmptyDialog(user);

    act(() => setAccountId(ACCOUNT_B));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(emptyStorageBucket).not.toHaveBeenCalled();
  });

  it("refreshes the emptied account but shows no success to the account selected since", async () => {
    const user = userEvent.setup();
    const gate = deferred<{ deleted: number }>();
    vi.mocked(emptyStorageBucket).mockReturnValue(gate.promise);
    const { invalidate } = renderStorage();
    const dialog = await openEmptyDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Empty bucket" }));

    act(() => setAccountId(ACCOUNT_B));
    await act(async () => gate.resolve({ deleted: 2 }));

    await waitFor(() =>
      expect(invalidatedKeys(invalidate)).toContainEqual(["storage-objects", ACCOUNT_A, null, "aws", "logs"]),
    );
    expect(invalidatedKeys(invalidate)).toContainEqual(["cloud-resources", ACCOUNT_A, null, "aws", "storage"]);
    expect(invalidatedKeys(invalidate).some((key) => key.includes(ACCOUNT_B))).toBe(false);
    expect(screen.queryByText(/Emptied logs/)).not.toBeInTheDocument();
  });

  it("reports a partial failure, keeps the bucket and still refreshes it", async () => {
    const user = userEvent.setup();
    vi.mocked(emptyStorageBucket).mockRejectedValue(
      new Error('Runtime request failed: Emptying bucket "logs" stopped after deletion started: S3 refused to delete 2 of 1000 entries (runtime_error)'),
    );
    const { invalidate } = renderStorage();
    const dialog = await openEmptyDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Empty bucket" }));

    expect(await screen.findByText(/Empty bucket did not finish for logs/)).toHaveTextContent(
      "stopped after deletion started: S3 refused to delete 2 of 1000 entries",
    );
    expect(invalidatedKeys(invalidate)).toContainEqual(["storage-objects", ACCOUNT_A, null, "aws", "logs"]);
    expect(screen.queryByText(/Emptied logs/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete logs" })).toBeInTheDocument();
    expect(deleteCloudResource).not.toHaveBeenCalled();
  });

  it("offers Empty bucket only once a bucket is picked, and red only inside its dialog", async () => {
    const user = userEvent.setup();
    renderStorage();

    await screen.findByText("logs");
    expect(screen.queryByRole("button", { name: "Empty bucket" })).not.toBeInTheDocument();
    await user.click(screen.getByText("logs"));
    expect(screen.getByRole("button", { name: "Empty bucket" })).not.toHaveClass("danger");
  });

  it("blocks dismissal, a second run and deleting the bucket while emptying", async () => {
    const user = userEvent.setup();
    const gate = deferred<{ deleted: number }>();
    vi.mocked(emptyStorageBucket).mockReturnValue(gate.promise);
    renderStorage();
    const dialog = await openEmptyDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Empty bucket" }));

    expect(within(dialog).getByRole("button", { name: "Emptying" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete logs" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete Selected/ })).not.toBeInTheDocument();

    await act(async () => gate.resolve({ deleted: 0 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(emptyStorageBucket).toHaveBeenCalledTimes(1);
  });

  it("shows why a bucket could not be deleted, naming that bucket", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteCloudResource).mockRejectedValue(
      new Error('Resource already exists or is in use: Bucket "logs" is not empty. Use Empty bucket to remove them, then delete the bucket. (resource_conflict)'),
    );
    renderStorage();

    await user.click(await screen.findByRole("button", { name: "Delete logs" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText(/Could not delete logs: .*Use Empty bucket/)).toBeInTheDocument();
    // The refused row can be confirmed again once the bucket is emptied.
    expect(screen.getByRole("button", { name: "Delete" })).toBeEnabled();
  });

  it("does not show a refusal that arrives after another account is selected", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(deleteCloudResource).mockReturnValue(gate.promise);
    renderStorage();
    await user.click(await screen.findByRole("button", { name: "Delete logs" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    act(() => setAccountId(ACCOUNT_B));
    await act(async () => gate.reject(new Error('Bucket "logs" is not empty. Use Empty bucket.')));

    await screen.findByText("logs");
    expect(screen.queryByText(/Could not delete logs/)).not.toBeInTheDocument();
  });

  it("names at most three resources in a bulk delete confirm", async () => {
    const user = userEvent.setup();
    vi.mocked(listCloudResources).mockResolvedValue(["a", "b", "c", "d", "e"].map((name) => storageBucket(name)));
    renderStorage();
    await screen.findByText("e");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (5)" }));

    expect(screen.getByText("Delete a, b, c and 2 more?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete 5" })).toBeInTheDocument();
  });

  it("adds the selected rows' delete warning to the bulk delete confirm", async () => {
    const user = userEvent.setup();
    const warning = "It is deleted immediately, with no recovery window.";
    vi.mocked(listCloudResources).mockResolvedValue(["a", "b"].map((name) => {
      const bucket = storageBucket(name);
      return { ...bucket, metadata: { ...bucket.metadata, deleteWarning: warning } };
    }));
    renderStorage();
    await screen.findByText("b");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));

    expect(screen.getByText(`Delete a and b? ${warning}`)).toBeInTheDocument();
  });

  it("deletes a selected child before the parent that holds it", async () => {
    const user = userEvent.setup();
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("sales"), storageBucket("sales/orders")]);
    const order: string[] = [];
    vi.mocked(deleteCloudResource).mockImplementation(async (_cloud, _service, id) => {
      order.push(`start ${id}`);
      await Promise.resolve();
      order.push(`end ${id}`);
    });
    renderStorage();
    await screen.findByText("sales");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));
    expect(screen.getByText("Delete sales and sales/orders?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete 2" }));

    await waitFor(() => expect(order).toHaveLength(4));
    expect(order).toEqual(["start sales/orders", "end sales/orders", "start sales", "end sales"]);
  });

  it.each(["vcnId", "parentId"])("deletes an opaque child before its parent using %s metadata", async (parentField) => {
    const user = userEvent.setup();
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("sales"), {...storageBucket("orders"), metadata: {[parentField]: "sales"}}]);
    const order: string[] = [];
    vi.mocked(deleteCloudResource).mockImplementation(async (_cloud, _service, id) => {
      order.push(`start ${id}`);
      await Promise.resolve();
      order.push(`end ${id}`);
    });
    renderStorage();
    await screen.findByText("sales");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));
    expect(screen.getByText("Delete sales and orders?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete 2" }));

    await waitFor(() => expect(order).toHaveLength(4));
    expect(order).toEqual(["start orders", "end orders", "start sales", "end sales"]);
  });

  it("sends every wave of a bulk delete to the account and region it was confirmed in", async () => {
    const user = userEvent.setup();
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("sales"), storageBucket("sales/orders")]);
    const gate = deferred<void>();
    vi.mocked(deleteCloudResource).mockImplementation(async (_cloud, _service, id) => {
      if (id === "sales/orders") return gate.promise;
    });
    renderStorage();
    await screen.findByText("sales");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));
    await user.click(screen.getByRole("button", { name: "Delete 2" }));

    // Confirmed on the default region, then both account and region switch while the first wave runs.
    act(() => setAccountId(ACCOUNT_B));
    act(() => setRegion("eu-west-1"));
    await act(async () => gate.resolve());

    await waitFor(() => expect(deleteCloudResource).toHaveBeenCalledTimes(2));
    const scopes = vi.mocked(deleteCloudResource).mock.calls.map((call) => call[4]);
    expect(scopes).toEqual([
      { accountId: ACCOUNT_A, region: null },
      { accountId: ACCOUNT_A, region: null },
    ]);
    act(() => setRegion(null));
  });

  it("does not show a bulk refusal that arrives after another account is selected", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(deleteCloudResource).mockImplementation(async (_cloud, _service, id) => {
      if (id === "logs") return gate.promise;
    });
    renderStorage();
    await screen.findByText("logs");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));
    await user.click(screen.getByRole("button", { name: "Delete 2" }));

    act(() => setAccountId(ACCOUNT_B));
    await act(async () => gate.reject(new Error('Bucket "logs" is not empty. Use Empty bucket.')));

    await screen.findByText("logs");
    expect(screen.queryByText(/Failed to delete 1 of 2/)).not.toBeInTheDocument();
  });

  it("keeps a failed empty's message with the account it ran in", async () => {
    const user = userEvent.setup();
    vi.mocked(emptyStorageBucket).mockRejectedValue(new Error("S3 refused to delete 1 of 1 entries"));
    renderStorage();
    const dialog = await openEmptyDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Empty bucket" }));
    await screen.findByText(/Empty bucket did not finish for logs/);

    act(() => setAccountId(ACCOUNT_B));

    await waitFor(() => expect(screen.queryByText(/Empty bucket did not finish/)).not.toBeInTheDocument());
  });

  it("pauses object writes in the bucket while it is being emptied", async () => {
    const user = userEvent.setup();
    const gate = deferred<{ deleted: number }>();
    vi.mocked(emptyStorageBucket).mockReturnValue(gate.promise);
    renderStorage();
    await user.click(await screen.findByText("logs"));
    expect(await screen.findByRole("button", { name: "Upload" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Empty bucket" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Empty bucket" }));

    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Upload" })).toHaveAttribute("title", "Empty bucket is running on this bucket.");
    await act(async () => gate.resolve({ deleted: 0 }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled());
  });

  it("keeps another bucket's refusal when a different bucket is emptied", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteCloudResource).mockRejectedValue(new Error('Bucket "assets" is not empty. Use Empty bucket.'));
    vi.mocked(emptyStorageBucket).mockResolvedValue({ deleted: 1 });
    renderStorage();
    await user.click(await screen.findByRole("button", { name: "Delete assets" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText(/Could not delete assets/);

    await user.click(screen.getByText("logs"));
    await user.click(screen.getByRole("button", { name: "Empty bucket" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Empty bucket" }));

    await screen.findByText(/Emptied logs/);
    expect(screen.getByText(/Could not delete assets/)).toBeInTheDocument();
  });

  it("clears a bucket's not-empty refusal once that bucket is emptied", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteCloudResource).mockRejectedValue(new Error('Bucket "logs" is not empty. Use Empty bucket.'));
    vi.mocked(emptyStorageBucket).mockResolvedValue({ deleted: 1 });
    renderStorage();
    await user.click(await screen.findByRole("button", { name: "Delete logs" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText(/Could not delete logs/);

    await user.click(screen.getByText("logs"));
    await user.click(screen.getByRole("button", { name: "Empty bucket" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Empty bucket" }));

    await screen.findByText(/Emptied logs/);
    expect(screen.queryByText(/Could not delete logs/)).not.toBeInTheDocument();
  });

  it("names each bucket a bulk delete could not remove, with its reason", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteCloudResource).mockImplementation(async (_cloud, _service, id) => {
      if (id === "logs") throw new Error('Bucket "logs" is not empty. Use Empty bucket to remove them.');
    });
    renderStorage();

    await screen.findByText("logs");
    await user.click(screen.getByLabelText("Select all resources"));
    await user.click(screen.getByRole("button", { name: "Delete Selected (2)" }));
    await user.click(screen.getByRole("button", { name: "Delete 2" }));

    const message = await screen.findByText(/Failed to delete 1 of 2 selected resource/);
    expect(message).toHaveTextContent('logs: Bucket "logs" is not empty. Use Empty bucket to remove them.');
  });
});

// Object actions the browser offers, so each kind of write can be started.
const awsStorageWriteSchema: ServiceSchema = {
  ...awsStorageSchema,
  capabilities: {
    ...awsStorageSchema.capabilities,
    objectActions: [
      { name: "list", label: "List objects", enabled: true, status: "available", runtimeRequired: true },
      { name: "upload", label: "Upload object", enabled: true, status: "available", runtimeRequired: true },
      { name: "delete", label: "Delete object", enabled: true, status: "available", runtimeRequired: true },
      { name: "createFolder", label: "Create folder", enabled: true, status: "available", runtimeRequired: true },
      { name: "copy", label: "Copy object", enabled: true, status: "available", runtimeRequired: true },
    ],
  },
};

const WAITING_FOR_WRITES = "Waiting for object writes to this bucket to finish.";

describe("DynamicResourceView Empty bucket and object writes already sent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(ACCOUNT_A);
    vi.mocked(getServiceSchema).mockResolvedValue(awsStorageWriteSchema);
    vi.mocked(listCloudResources).mockResolvedValue([storageBucket("logs"), storageBucket("assets")]);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) => storageBucket(id));
    vi.mocked(listStorageObjects).mockResolvedValue({
      prefix: "",
      objects: [{ key: "a.txt", name: "a.txt", type: "object", size: 1, lastModified: null, metadata: {} }],
    });
    vi.mocked(copyStorageObject).mockResolvedValue(undefined);
    vi.mocked(deleteStorageObject).mockResolvedValue(undefined);
    vi.mocked(uploadStorageObject).mockResolvedValue(undefined);
  });

  async function openMoveOrCopy(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTitle("Move / Copy a.txt"));
    return screen.findByRole("dialog");
  }

  // Each write is held open by the call that lands in logs. Empty bucket on
  // logs has to wait for it, then come back once it settles.
  const writes: Array<{
    name: string;
    held: () => ReturnType<typeof vi.fn>;
    start: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  }> = [
    {
      name: "an upload",
      held: () => vi.mocked(uploadStorageObject),
      start: async (user) => {
        await user.upload(screen.getByLabelText("Choose file to upload"), new File(["x"], "new.txt"));
      },
    },
    {
      name: "a new folder",
      held: () => vi.mocked(uploadStorageObject),
      start: async (user) => {
        await user.click(screen.getByRole("button", { name: "New folder" }));
        await user.type(screen.getByPlaceholderText("new-folder/"), "docs");
        await user.click(screen.getByRole("button", { name: "Create folder" }));
      },
    },
    {
      name: "an object delete",
      held: () => vi.mocked(deleteStorageObject),
      start: async (user) => {
        await user.click(screen.getByTitle("Delete a.txt"));
        await user.click(screen.getByRole("button", { name: "Delete" }));
      },
    },
    {
      name: "a bulk object delete",
      held: () => vi.mocked(deleteStorageObject),
      start: async (user) => {
        await user.click(screen.getByLabelText("Select a.txt"));
        await user.click(screen.getByRole("button", { name: "Delete 1" }));
        const confirm = screen.getByText("Delete 1 object?").parentElement!;
        await user.click(within(confirm).getByRole("button", { name: "Delete" }));
      },
    },
    {
      name: "a move whose copy is done and whose source delete is not",
      held: () => vi.mocked(deleteStorageObject),
      start: async (user) => {
        const dialog = await openMoveOrCopy(user);
        await user.clear(within(dialog).getByLabelText("Destination key"));
        await user.type(within(dialog).getByLabelText("Destination key"), "moved.txt");
        // The tab and the submit button are both named Move; the submit is last.
        const moveButtons = within(dialog).getAllByRole("button", { name: "Move" });
        await user.click(moveButtons[moveButtons.length - 1]);
      },
    },
  ];

  for (const write of writes) {
    it(`waits for ${write.name} already sent to the bucket`, async () => {
      const user = userEvent.setup();
      const gate = deferred<void>();
      write.held().mockReturnValue(gate.promise);
      renderStorage();
      await user.click(await screen.findByText("logs"));
      await screen.findByText("a.txt");
      expect(screen.getByRole("button", { name: "Empty bucket" })).toBeEnabled();

      await write.start(user);

      await waitFor(() => expect(screen.getByRole("button", { name: "Empty bucket" })).toBeDisabled());
      expect(screen.getByRole("button", { name: "Empty bucket" })).toHaveAttribute("title", WAITING_FOR_WRITES);
      await act(async () => gate.resolve());
      await waitFor(() => expect(screen.getByRole("button", { name: "Empty bucket" })).toBeEnabled());
      expect(emptyStorageBucket).not.toHaveBeenCalled();
    });
  }

  it("waits for a copy into the bucket started from another bucket", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(copyStorageObject).mockReturnValue(gate.promise);
    renderStorage();
    await user.click(await screen.findByText("assets"));
    await screen.findByText("a.txt");
    const dialog = await openMoveOrCopy(user);
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    await user.selectOptions(await within(dialog).findByLabelText("Destination bucket"), "logs");
    const copyButtons = within(dialog).getAllByRole("button", { name: "Copy" });
    await user.click(copyButtons[copyButtons.length - 1]);
    await user.keyboard("{Escape}");

    await user.click(screen.getByText("logs"));

    await waitFor(() => expect(screen.getByRole("button", { name: "Empty bucket" })).toBeDisabled());
    await act(async () => gate.resolve());
    await waitFor(() => expect(screen.getByRole("button", { name: "Empty bucket" })).toBeEnabled());
  });

  it("does not wait for a write to another bucket or another account", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    vi.mocked(uploadStorageObject).mockReturnValue(gate.promise);
    renderStorage();
    await user.click(await screen.findByText("assets"));
    await screen.findByText("a.txt");
    await user.upload(screen.getByLabelText("Choose file to upload"), new File(["x"], "new.txt"));

    await user.click(screen.getByText("logs"));
    expect(await screen.findByRole("button", { name: "Empty bucket" })).toBeEnabled();

    act(() => setAccountId(ACCOUNT_B));
    await user.click(await screen.findByText("assets"));
    expect(await screen.findByRole("button", { name: "Empty bucket" })).toBeEnabled();
    await act(async () => gate.resolve());
  });

  describe("Key Vault deleted secrets view", () => {
    const secretsSchema: ServiceSchema = {
      cloud: "azure",
      service: "secrets",
      displayName: "Key Vault",
      fields: [],
      filters: [
        { name: "search", label: "Search", type: "text", required: false },
        {
          name: "state",
          label: "View",
          type: "select",
          required: false,
          defaultValue: "active",
          options: [
            { label: "Active secrets", value: "active" },
            { label: "Deleted secrets", value: "deleted" },
          ],
        },
      ],
      actions: ["list", "delete", "inspect"],
      columns: [{ name: "name", label: "Secret name" }, { name: "status", label: "Status" }],
    };
    const azureStatus: CloudStatus = { ...cloudStatus, cloud: "azure", endpoint: "http://localhost:4577" };
    const activeSecret: CloudResource = {
      id: "db-password", name: "db-password", cloud: "azure", service: "secrets", type: "secret",
      region: null, createdAt: null, status: "enabled", metadata: {},
    };
    const deletedSecret: CloudResource = { ...activeSecret, id: "old-token", name: "old-token", status: "deleted" };

    function renderSecrets() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <DynamicResourceView
            cloud="azure"
            service="secrets"
            serviceAvailability="available"
            cloudStatus={azureStatus}
            onOpenInfo={vi.fn()}
          />
        </QueryClientProvider>,
      );
    }

    beforeEach(() => {
      vi.mocked(getServiceSchema).mockResolvedValue(secretsSchema);
      vi.mocked(listCloudResources).mockImplementation(async (_cloud, _service, _search, _signal, filters) =>
        filters?.state === "deleted" ? [deletedSecret] : [activeSecret],
      );
      vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) =>
        id === "old-token" ? deletedSecret : activeSecret,
      );
    });

    it("lists active secrets first and switches to the deleted ones without offering delete", async () => {
      const user = userEvent.setup();
      renderSecrets();

      expect(await screen.findByText("db-password")).toBeInTheDocument();
      expect(listCloudResources).toHaveBeenLastCalledWith("azure", "secrets", "", expect.anything(), { state: "active" });
      expect(screen.getByRole("button", { name: "Delete db-password" })).toBeInTheDocument();
      expect(screen.getByLabelText("Select all resources")).toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText("View"), "deleted");

      expect(await screen.findByText("old-token")).toBeInTheDocument();
      expect(listCloudResources).toHaveBeenLastCalledWith("azure", "secrets", "", expect.anything(), { state: "deleted" });
      expect(screen.queryByRole("button", { name: "Delete old-token" })).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Select all resources")).not.toBeInTheDocument();
    });

    it("offers recover and purge for a selected deleted secret", async () => {
      const user = userEvent.setup();
      renderSecrets();
      await user.selectOptions(await screen.findByLabelText("View"), "deleted");
      await user.click(await screen.findByText("old-token"));

      expect(await screen.findByRole("button", { name: "Recover" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Purge" })).toBeEnabled();
    });

    it("does not render a view selector for a service that declares no state filter", async () => {
      vi.mocked(getServiceSchema).mockResolvedValue(schema);
      vi.mocked(listCloudResources).mockResolvedValue([summary]);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <DynamicResourceView cloud="aws" service="cognito" serviceAvailability="available" cloudStatus={cloudStatus} onOpenInfo={vi.fn()} />
        </QueryClientProvider>,
      );

      await screen.findByText("pool-a");
      expect(screen.queryByLabelText("View")).not.toBeInTheDocument();
      expect(listCloudResources).toHaveBeenLastCalledWith("aws", "cognito", "", expect.anything(), undefined);
    });
  });

  describe("declared list filters", () => {
    const filteredSchema: ServiceSchema = {
      cloud: "aws",
      service: "serverless",
      displayName: "Serverless",
      fields: [],
      filters: [
        { name: "search", label: "Search", type: "text", required: false },
        {
          name: "kind",
          label: "Kind",
          type: "select",
          required: false,
          options: [
            { label: "Functions", value: "function" },
          ],
        },
        { name: "runtime", label: "Runtime", type: "text", required: false },
        { name: "notes", label: "Notes", type: "textarea", required: false },
      ],
      actions: ["list"],
      columns: [{ name: "name", label: "Name" }],
    };

    function renderFiltered() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <DynamicResourceView cloud="aws" service="serverless" serviceAvailability="available" cloudStatus={cloudStatus} onOpenInfo={vi.fn()} />
        </QueryClientProvider>,
      );
    }

    beforeEach(() => {
      vi.mocked(getServiceSchema).mockResolvedValue(filteredSchema);
      vi.mocked(listCloudResources).mockResolvedValue([summary]);
    });

    it("paints each select and text filter once and lists unfiltered until one is set", async () => {
      renderFiltered();

      const kind = await screen.findByLabelText("Kind");
      expect(within(kind).getAllByRole("option").map((option) => option.textContent)).toEqual(["All", "Functions"]);
      expect(screen.getByLabelText("Runtime")).toBeInTheDocument();
      expect(screen.getAllByLabelText("Filter resources")).toHaveLength(1);
      expect(screen.queryByLabelText("Notes")).not.toBeInTheDocument();
      await screen.findByText("pool-a");
      expect(listCloudResources).toHaveBeenLastCalledWith("aws", "serverless", "", expect.anything(), undefined);
    });

    it("sends a chosen filter to the list call and refetches when it changes", async () => {
      const user = userEvent.setup();
      renderFiltered();

      await user.selectOptions(await screen.findByLabelText("Kind"), "function");
      await waitFor(() =>
        expect(listCloudResources).toHaveBeenLastCalledWith("aws", "serverless", "", expect.anything(), { kind: "function" }),
      );

      await user.type(screen.getByLabelText("Runtime"), "python");
      await waitFor(() =>
        expect(listCloudResources).toHaveBeenLastCalledWith("aws", "serverless", "", expect.anything(), {
          kind: "function",
          runtime: "python",
        }),
      );

      await user.selectOptions(screen.getByLabelText("Kind"), "");
      await waitFor(() =>
        expect(listCloudResources).toHaveBeenLastCalledWith("aws", "serverless", "", expect.anything(), { runtime: "python" }),
      );
    });
  });
});

describe("DynamicResourceView a field that names another resource", () => {
  const keyA: CloudResource = {
    id: "key/key-a",
    name: "key-a",
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    metadata: {},
  };
  const keyB: CloudResource = {...keyA, id: "key/key-b", name: "key-b"};

  const optionsSchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [
      {
        name: "kind",
        label: "Kind",
        type: "select",
        required: true,
        defaultValue: "keys",
        options: [
          {label: "Key", value: "keys"},
          {label: "Alias", value: "aliases"},
        ],
      },
      {
        name: "aliasTargetKey",
        label: "Target key",
        type: "select",
        required: false,
        visibleWhen: {field: "kind", equals: "aliases"},
        requiredWhen: {field: "kind", equals: "aliases"},
        optionsFrom: "key",
      },
    ],
    filters: [],
    actions: ["list", "create", "delete", "inspect"],
    columns: [{name: "name", label: "Name"}],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(optionsSchema);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) =>
      id === keyB.id ? keyB : keyA,
    );
  });

  it("says so when a key was made but the name it was to be known by could not be", async () => {
    vi.mocked(listCloudResources).mockResolvedValue([keyA]);
    vi.mocked(createCloudResource).mockResolvedValue({
      ...keyB,
      metadata: {...keyB.metadata, namesUnavailable: true},
    });

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const {container} = render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("key-a");
    await user.click(screen.getByRole("button", {name: "Create"}));
    const form = container.querySelector("form.dynamic-form");
    if (!form) throw new Error("the create form did not open");
    await user.click(within(form as HTMLElement).getByRole("button", {name: "Create"}));

    // The key was made, so the operator is told the name is not there rather
    // than left to look for a name that was never made.
    await waitFor(() =>
      expect(screen.getByText(/the name it was to be known by could not be made/)).toBeDefined(),
    );
  });

  it("offers a key created while the page was open", async () => {
    let created = false;
    vi.mocked(listCloudResources).mockImplementation(async () => (created ? [keyA, keyB] : [keyA]));
    vi.mocked(createCloudResource).mockImplementation(async () => {
      created = true;
      return keyB;
    });

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const {container} = render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const openCreateForm = async () => {
      await user.click(screen.getByRole("button", {name: "Create"}));
      const form = container.querySelector("form.dynamic-form");
      if (!form) throw new Error("the create form did not open");
      return within(form as HTMLElement);
    };

    await screen.findByText("key-a");

    const firstForm = await openCreateForm();
    await user.click(firstForm.getByRole("button", {name: "Create"}));

    await waitFor(() => expect(createCloudResource).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("form.dynamic-form")).toBeNull());

    // The target's choices are a query of their own; a create has to refresh it,
    // not only the table's rows, or the key just made is missing from the form.
    await waitFor(() =>
      expect(
        vi.mocked(listCloudResources).mock.calls.filter(([, , search]) => search === undefined).length,
      ).toBeGreaterThanOrEqual(2),
    );

    const reopened = await openCreateForm();
    await user.selectOptions(reopened.getByLabelText(/Kind/), "aliases");
    const target = reopened.getByLabelText(/Target key/);
    const values = within(target)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).value);

    expect(values).toContain(keyB.id);
  });

  it("refreshes the choices as well as the table", async () => {
    vi.mocked(listCloudResources).mockResolvedValue([keyA]);

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("key-a");

    const before = vi.mocked(listCloudResources).mock.calls.length;

    await user.click(screen.getByRole("button", {name: "Refresh"}));

    // The Refresh button refreshes the table and the choices with it: the
    // choices are a query of their own, and a refresh that leaves them alone
    // keeps offering a key that is gone.
    await waitFor(() => {
      const calls = vi.mocked(listCloudResources).mock.calls.slice(before);
      expect(calls.some(([, , search]) => search === undefined)).toBe(true);
      expect(calls.some(([, , search]) => search === "")).toBe(true);
    });
  });

  it("says so when the target keys could not be loaded, and asks again", async () => {
    let failing = true;
    vi.mocked(listCloudResources).mockImplementation(async (_cloud, _service, search) => {
      if (search === undefined && failing) throw new Error("the runtime is not answering");
      return [keyA];
    });

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const {container} = render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("key-a");

    await user.click(screen.getByRole("button", {name: "Create"}));
    const form = container.querySelector("form.dynamic-form");
    if (!form) throw new Error("the create form did not open");
    const withinForm = within(form as HTMLElement);

    await user.selectOptions(withinForm.getByLabelText(/Kind/), "aliases");

    // An empty dropdown and a failed request look the same to the caller, so
    // the failure is said so beside the field that needs the choices.
    const failure = await withinForm.findByText(/The options could not be loaded/);
    expect(failure.textContent).toContain("the runtime is not answering");

    failing = false;
    await user.click(withinForm.getByRole("button", {name: "Retry"}));

    await waitFor(() =>
      expect(
        within(form as HTMLElement).queryByText(/The options could not be loaded/),
      ).toBeNull(),
    );
  });
});

describe("DynamicResourceView a service whose kinds do not take the same actions", () => {
  const key: CloudResource = {
    id: "key/key-a",
    name: "key-a",
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    metadata: {},
  };
  const alias: CloudResource = {...key, id: "alias/alias-a", name: "alias/alias-a", type: "alias"};

  const tagSchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
    capabilities: {
      resourceActions: [
        {name: "list", label: "List keys", enabled: true, status: "available"},
        {name: "inspect", label: "Inspect key", enabled: true, status: "available"},
        {
          name: "updateTags",
          label: "Edit tags",
          enabled: true,
          status: "available",
          // An alias carries no tags of its own.
          excludedTypes: ["alias"],
        },
      ],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(tagSchema);
    vi.mocked(listCloudResources).mockResolvedValue([key, alias]);
    vi.mocked(getCloudResource).mockImplementation(async (_cloud, _service, id) =>
      id === alias.id ? alias : key,
    );
  });

  it("offers the tag editor for a key and not for an alias", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("key-a"));
    expect(await screen.findByRole("button", {name: /Edit tags/})).toBeDefined();

    await user.click(screen.getByText("alias/alias-a"));

    await waitFor(() => expect(screen.queryByRole("button", {name: /Edit tags/})).toBeNull());
  });
});

describe("DynamicResourceView the certificate of a payment key", () => {
  const ARN = "arn:aws:payment-cryptography:us-east-1:000000000000:key/abc";
  const key: CloudResource = {
    id: ARN,
    name: ARN,
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    status: "CREATE_COMPLETE",
    metadata: {
      enabled: true,
      keyClass: "ASYMMETRIC_KEY_PAIR",
      publicKeyCertificate: "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0t",
      publicKeyCertificateState: "signed",
    },
  };

  const paymentSchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
  };

  // The table's rows carry no certificate: the question is asked of the key
  // that is inspected, and the row is not the key that was read.
  const row: CloudResource = {
    ...key,
    metadata: {enabled: true, keyClass: "ASYMMETRIC_KEY_PAIR"},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(paymentSchema);
    vi.mocked(listCloudResources).mockResolvedValue([row]);
    vi.mocked(getCloudResource).mockResolvedValue(key);
  });

  it("shows the certificate of the key that was inspected", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(ARN));

    // The certificate is part of the key's detail, so the panel waits for it.
    expect(await screen.findByLabelText("Public key certificate")).toBeDefined();
  });

  it("says so when the inspected key has no public half", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    vi.mocked(getCloudResource).mockResolvedValue({
      ...key,
      metadata: {
        enabled: true,
        keyClass: "SYMMETRIC_KEY",
        publicKeyCertificateState: "no-public-half",
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(ARN));

    expect(await screen.findByText(/no public half/)).toBeDefined();
    expect(screen.queryByLabelText("Public key certificate")).toBeNull();
  });

  it("says nothing about the key until its detail has been read", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    // The detail never comes, so the panel waits for it.
    vi.mocked(getCloudResource).mockImplementation(() => new Promise(() => undefined));
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(ARN));

    // The panel must not speak about a key it has not read: the row on screen
    // carries no certificate, and a state it does not carry must not be
    // invented for it.
    await waitFor(() => expect(getCloudResource).toHaveBeenCalled());
    expect(screen.queryByText(/did not say what state the certificate is in/)).toBeNull();
    expect(screen.queryByText(/no public half/)).toBeNull();
    expect(screen.queryByLabelText("Public key certificate")).toBeNull();
  });

  it("says so when the key itself could not be read", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    vi.mocked(getCloudResource).mockRejectedValue(new Error("The runtime is not answering."));
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(ARN));

    // The key could not be read, so nothing is known of its certificate, and
    // the console says that rather than staying silent.
    expect(await screen.findByText(/its certificate is unknown/)).toBeDefined();
  });
});

describe("DynamicResourceView empty list", () => {
  function renderEmpty(cloud: "aws" | "azure", service: "messaging" | "storage" | "email", displayName: string, status: CloudStatus, global = false) {
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud,
      service,
      displayName,
      fields: [],
      filters: [],
      actions: ["list"],
      columns: [{ name: "name", label: "Name" }],
    });
    vi.mocked(listCloudResources).mockResolvedValue([]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud={cloud}
          service={service}
          serviceAvailability="available"
          serviceGlobal={global}
          cloudStatus={status}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    setRegion(null);
  });

  it("names the selected AWS region", async () => {
    setRegion("eu-west-3");
    renderEmpty("aws", "messaging", "Amazon SQS", { ...cloudStatus, region: "us-east-1" });

    expect(await screen.findByRole("heading", { name: "No resources in eu-west-3 yet." })).toBeInTheDocument();
    expect(
      screen.getByText("The connected runtime returned no resources for Amazon SQS in eu-west-3."),
    ).toBeInTheDocument();
  });

  it("names no region on the console default, whatever the last status answer said", async () => {
    renderEmpty("aws", "messaging", "Amazon SQS", { ...cloudStatus, region: "eu-west-3" });

    expect(await screen.findByRole("heading", { name: "No resources yet." })).toBeInTheDocument();
  });

  it("names no region for the shared SES inbox", async () => {
    setRegion("eu-west-3");
    renderEmpty("aws", "email", "Amazon SES", { ...cloudStatus, region: "eu-west-3" }, true);

    expect(await screen.findByRole("heading", { name: "No resources yet." })).toBeInTheDocument();
  });

  it("names no region for a global AWS service", async () => {
    setRegion("eu-west-3");
    renderEmpty("aws", "storage", "Amazon S3", { ...cloudStatus, region: "eu-west-3" }, true);

    expect(await screen.findByRole("heading", { name: "No resources yet." })).toBeInTheDocument();
    expect(screen.getByText("The connected runtime returned no resources for Amazon S3.")).toBeInTheDocument();
  });

  it("says nothing matched when a search narrowed the list to nothing", async () => {
    const user = userEvent.setup();
    renderEmpty("azure", "messaging", "Service Bus", { ...cloudStatus, cloud: "azure" });
    await screen.findByRole("heading", { name: "No resources yet." });

    await user.type(screen.getByRole("textbox", { name: "Filter resources" }), "zzz");

    expect(await screen.findByRole("heading", { name: "No matching resources." })).toBeInTheDocument();
    expect(screen.getByText("Nothing in Service Bus matches the current search or filters.")).toBeInTheDocument();
  });

  it("names no region for Azure", async () => {
    setRegion("eu-west-3");
    renderEmpty("azure", "messaging", "Service Bus", { ...cloudStatus, cloud: "azure" });

    expect(await screen.findByRole("heading", { name: "No resources yet." })).toBeInTheDocument();
    expect(screen.getByText("The connected runtime returned no resources for Service Bus.")).toBeInTheDocument();
  });
});

describe("DynamicResourceView SES inbox order", () => {
  const sesSchema: ServiceSchema = {
    cloud: "aws",
    service: "email",
    displayName: "Amazon SES",
    fields: [],
    filters: [],
    actions: ["list"],
    columns: [{ name: "name", label: "Subject" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    setRegion(null);
    vi.mocked(getServiceSchema).mockResolvedValue(sesSchema);
  });

  it("renders inbox resources in the order returned by the API", async () => {
    const olderEmail: CloudResource = {
      ...summary,
      id: "email-older",
      name: "Older message",
      service: "email",
      type: "email",
      createdAt: "2026-01-01T00:00:00Z",
    };
    const newerEmail: CloudResource = {
      ...olderEmail,
      id: "email-newer",
      name: "Newer message",
      createdAt: "2026-01-02T00:00:00Z",
    };
    vi.mocked(listCloudResources).mockResolvedValue([olderEmail, newerEmail]);

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DynamicResourceView
          cloud="aws"
          service="email"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const rows = within(await screen.findByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getByRole("button").textContent)).toEqual([
      "Older message",
      "Newer message",
    ]);
  });
});

describe("DynamicResourceView the usage of a payment key", () => {
  const ARN = "arn:aws:payment-cryptography:us-east-1:000000000000:key/abc";
  const key: CloudResource = {
    id: `key/${ARN}`,
    name: ARN,
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    status: "CREATE_COMPLETE",
    metadata: {enabled: false},
  };
  // The table's row is the row of the table: it is not the key that was read,
  // and it says something else about the key's usage.
  const row: CloudResource = {...key, metadata: {enabled: true}};

  const paymentSchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
    capabilities: {
      resourceActions: [
        "list",
        "inspect",
        {name: "setKeyUsage", label: "Enable or disable key", enabled: true, status: "available", runtimeRequired: true},
      ],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(paymentSchema);
    vi.mocked(listCloudResources).mockResolvedValue([row]);
    vi.mocked(getCloudResource).mockResolvedValue(key);
  });

  function renderPayment() {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }

  it("states the usage of the key that was read", async () => {
    const user = userEvent.setup();
    renderPayment();

    await user.click(await screen.findByText(ARN));

    expect(await screen.findByText(/The key is disabled/)).toBeDefined();
    expect(screen.getByRole("button", {name: /Enable key/})).toBeDefined();
  });

  it("says nothing about the key until its detail has been read", async () => {
    const user = userEvent.setup();
    // The detail never comes, so the panel waits for it.
    vi.mocked(getCloudResource).mockImplementation(() => new Promise(() => undefined));
    renderPayment();

    await user.click(await screen.findByText(ARN));

    // The panel must not speak about a key it has not read: the row on screen
    // is not the key that was read, and the usage it carries must not be
    // stated as the key's own.
    await screen.findByText("Usage");
    expect(screen.queryByText(/The key may be used/)).toBeNull();
    expect(screen.queryByText(/The key is disabled/)).toBeNull();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("says so when the key itself could not be read", async () => {
    const user = userEvent.setup();
    vi.mocked(getCloudResource).mockRejectedValue(new Error("The runtime is not answering."));
    renderPayment();

    await user.click(await screen.findByText(ARN));

    // The key could not be read, so nothing is known of its usage, and the
    // console says that rather than speaking from the row.
    expect(await screen.findByText(/whether it may be used is unknown/)).toBeDefined();
    expect(screen.queryByText(/The key may be used/)).toBeNull();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });
});

describe("DynamicResourceView the policy of a payment key", () => {
  const keyRow: CloudResource = {
    id: "key/key-a",
    name: "key-a",
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    metadata: {},
  };
  const keyDetail: CloudResource = {
    ...keyRow,
    metadata: {keyPolicy: '{"Version":"2012-10-17","Statement":[]}'},
  };

  const keySchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
  };

  const renderView = () => {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(keySchema);
    vi.mocked(listCloudResources).mockResolvedValue([keyRow]);
    vi.mocked(getCloudResource).mockResolvedValue(keyDetail);
  });

  it("shows the policy of the key it read", async () => {
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByText("key-a"));

    // The row of the table carries no policy, so the panel speaks about the
    // detail it read.
    expect(
      await screen.findByText("The policy that lets another account use this key."),
    ).toBeInTheDocument();
  });

  it("says the key could not be read, rather than speaking about a key it has not read", async () => {
    vi.mocked(getCloudResource).mockRejectedValue(new Error("the runtime is not answering"));
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByText("key-a"));

    // The row would say the key holds no policy, which is a claim about a key
    // the console never read.
    expect(
      await screen.findByText("The key could not be read, so its policy is unknown."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No policy: the key is used only by the account that holds it."),
    ).toBeNull();
  });
});

describe("DynamicResourceView a partial inspect", () => {
  const reason = "Parameter values are never returned to the console, so the inspector shows metadata only.";
  const parameter: CloudResource = {
    id: "/app/db/url",
    name: "/app/db/url",
    cloud: "aws",
    service: "parameters",
    type: "parameter",
    region: null,
    createdAt: null,
    metadata: {parameterType: "String", valueWithheld: true},
  };
  const parametersSchema: ServiceSchema = {
    cloud: "aws",
    service: "parameters",
    displayName: "Parameter Store",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
    capabilities: {
      resourceActions: [
        {name: "list", label: "List parameters", enabled: true, status: "available"},
        {name: "inspect", label: "Inspect parameter", enabled: true, status: "partial", reason},
      ],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(parametersSchema);
    vi.mocked(listCloudResources).mockResolvedValue([parameter]);
    vi.mocked(getCloudResource).mockResolvedValue(parameter);
  });

  it("puts the schema's reason in the inspector", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="parameters"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText("/app/db/url"));

    expect(await screen.findByRole("note")).toHaveTextContent(reason);
  });
});

describe("DynamicResourceView the material a payment key leaves under", () => {
  const CARRIED_ARN = "arn:aws:payment-cryptography:us-east-1:000000000000:key/carried";
  const WRAPPING_ARN = "arn:aws:payment-cryptography:us-east-1:000000000000:key/wrapping";

  const carried: CloudResource = {
    id: `key/${CARRIED_ARN}`,
    name: CARRIED_ARN,
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    status: "CREATE_COMPLETE",
    metadata: {
      enabled: true,
      exportable: true,
      keyAlgorithm: "AES_256",
      keyUsage: "TR31_P1_PIN_GENERATION_KEY",
      keyModesOfUse: {Generate: true},
      arn: CARRIED_ARN,
    },
  };

  const wrapping: CloudResource = {
    id: `key/${WRAPPING_ARN}`,
    name: WRAPPING_ARN,
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    status: "CREATE_COMPLETE",
    metadata: {
      enabled: true,
      exportable: true,
      mayWrap: true,
      keyAlgorithm: "AES_256",
      keyUsage: "TR31_K0_KEY_ENCRYPTION_KEY",
      keyModesOfUse: {Wrap: true, Unwrap: true},
      // The request names the wrapping key by its ARN, so a key the console can
      // offer carries one.
      arn: WRAPPING_ARN,
    },
  };

  /** A key of the account that the service does not say may wrap another one. */
  const paymentOnly: CloudResource = {
    id: "key/arn:aws:payment-cryptography:us-east-1:000000000000:key/payment",
    name: "arn:aws:payment-cryptography:us-east-1:000000000000:key/payment",
    cloud: "aws",
    service: "paymentcryptography",
    type: "key",
    region: "us-east-1",
    createdAt: null,
    status: "CREATE_COMPLETE",
    metadata: {
      enabled: true,
      exportable: true,
      mayWrap: false,
      keyAlgorithm: "AES_256",
      keyUsage: "TR31_D0_SYMMETRIC_DATA_ENCRYPTION_KEY",
      keyModesOfUse: {Encrypt: true, Decrypt: true},
    },
  };

  const exportSchema: ServiceSchema = {
    cloud: "aws",
    service: "paymentcryptography",
    displayName: "Payment Cryptography",
    fields: [
      {
        name: "wrappingKeyArn",
        label: "Wrapping key",
        type: "select",
        required: false,
        optionsFrom: "key",
      },
    ],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{name: "name", label: "Name"}],
    pairings: [
      {
        discriminator: "keyAlgorithm",
        allowed: {AES_256: ["AES_256"]},
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue(exportSchema);
    vi.mocked(getCloudResource).mockResolvedValue(carried);
  });

  it("does not read the account's own list while the runtime is unreachable", async () => {
    // The panel offers the keys the account holds, but the runtime is not
    // there to be asked, so the list is not read: the two rules that ask for
    // it are one condition, and neither of them asks while the runtime is away.
    vi.mocked(listCloudResources).mockResolvedValue([carried]);

    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={{...cloudStatus, runtime: "unavailable"}}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // The runtime is not there, so the view says so rather than asking it.
    await screen.findByText(/is not reachable/);

    // The account's own list is the one read with no search of its own.
    const accountReads = vi.mocked(listCloudResources).mock.calls.filter((call) => call[2] === undefined);
    expect(accountReads).toHaveLength(0);
  });

  it("offers a wrapping key under the name it was given", async () => {
    // A key has no name of its own, so an ARN is all the console could offer.
    // The alias that names it is what the operator knows it by.
    const named: CloudResource = {
      ...wrapping,
      metadata: {...wrapping.metadata, names: ["alias/prosa-kek"]},
    };
    vi.mocked(listCloudResources).mockImplementation(async (_cloud, _service, search) =>
      search === undefined ? [carried, named] : [carried],
    );

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(CARRIED_ARN));

    const select = await screen.findByLabelText("Wrapping key");
    const options = within(select)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).textContent ?? "");

    // The option is offered under the alias, and the value is still the key, so
    // the service is asked for exactly the key that was chosen.
    expect(options.some((text) => text.includes("alias/prosa-kek"))).toBe(true);
    // The ARN is beside the alias, so an alias in a list of keys reads as the
    // key it names and not as another kind of resource.
    expect(options.some((text) => text.includes("alias/prosa-kek") && text.includes(named.name))).toBe(
      true,
    );
    const values = within(select)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).value);
    expect(values).toContain(named.id);
  });

  it("offers the wrapping keys the account holds, not the rows the table shows", async () => {
    // The table's rows are the ones the search box narrowed; the keys a wrapping
    // key may be chosen from come from the service's own list.
    vi.mocked(listCloudResources).mockImplementation(async (_cloud, _service, search) =>
      search === undefined ? [carried, wrapping] : [carried],
    );

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.type(await screen.findByLabelText("Filter resources"), "carried");
    await user.click(await screen.findByText(CARRIED_ARN));

    const select = await screen.findByLabelText("Wrapping key");
    const values = within(select)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).value);

    // The account holds a key that may carry this one, so it is offered, even
    // though the table is showing one row.
    expect(values).toContain(wrapping.id);
  });

  it("offers only the keys the service says may wrap", async () => {
    // The import form names the key the block is wrapped under, and the
    // service refuses any other key, so the choices are the keys it says may
    // wrap.
    const importSchema: ServiceSchema = {
      ...exportSchema,
      actions: ["list", "create", "inspect"],
      fields: [
        {
          name: "wrappingKeyArn",
          label: "Wrapping key",
          type: "select",
          required: false,
          optionsFrom: "key",
          optionsState: "mayWrap",
        },
      ],
    };
    vi.mocked(getServiceSchema).mockResolvedValue(importSchema);
    vi.mocked(listCloudResources).mockResolvedValue([carried, wrapping, paymentOnly]);

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", {name: /^Create$/}));

    const select = await screen.findByLabelText("Wrapping key");
    const values = within(select)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).value);

    expect(values).toContain(wrapping.id);
    expect(values).not.toContain(paymentOnly.id);
  });

  it("offers the wrapping keys even when the form names no other resource", async () => {
    // The account's own list is the panel's data, not the create form's, so it
    // does not hang on whether the schema declares a field that names another
    // resource.
    vi.mocked(getServiceSchema).mockResolvedValue({...exportSchema, fields: []});
    vi.mocked(listCloudResources).mockResolvedValue([carried, wrapping]);

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(CARRIED_ARN));

    const select = await screen.findByLabelText("Wrapping key");
    const values = within(select)
      .getAllByRole("option")
      .map((option) => (option as HTMLOptionElement).value);

    expect(values).toContain(wrapping.id);
  });

  it("says so when the key itself could not be read", async () => {
    vi.mocked(listCloudResources).mockImplementation(async () => [
      {...carried, metadata: {...carried.metadata, exportable: false}},
    ]);
    vi.mocked(getCloudResource).mockRejectedValue(new Error("The runtime is not answering."));

    const user = userEvent.setup();
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="paymentcryptography"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByText(CARRIED_ARN));

    // The key could not be read, so nothing is known of the material it leaves
    // under, and the console says that rather than speaking about a key it has
    // not read.
    expect(await screen.findByText(/its material is unknown/)).toBeDefined();
    expect(screen.queryByText(/not exportable/)).toBeNull();
    expect(screen.queryByRole("button", {name: /Export key/i})).toBeNull();
  });
});

describe("DynamicResourceView bulk delete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud: "aws",
      service: "notifications",
      displayName: "Amazon SNS",
      fields: [],
      filters: [],
      actions: ["list", "inspect", "delete"],
      columns: [{ name: "name", label: "Name" }],
    });
  });

  function renderTopics() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="aws"
          service="notifications"
          serviceAvailability="available"
          cloudStatus={cloudStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }

  it("is not offered on an empty list, where there is nothing to select", async () => {
    vi.mocked(listCloudResources).mockResolvedValue([]);
    renderTopics();

    await screen.findByRole("heading", { name: /No resources yet/ });
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
  });

  it("appears only once rows are selected, and is red only on its confirm step", async () => {
    const user = userEvent.setup();
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "orders", name: "orders", service: "notifications", type: "topic" },
      { ...summary, id: "audit", name: "audit", service: "notifications", type: "topic" },
    ]);
    renderTopics();

    await screen.findByText("orders");
    expect(screen.queryByRole("button", { name: /Delete Selected/ })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Select orders"));

    const bulk = screen.getByRole("button", { name: "Delete Selected (1)" });
    expect(bulk).not.toHaveClass("danger");
    await user.click(bulk);
    expect(screen.getByRole("button", { name: "Delete 1" })).toHaveClass("danger");
  });

  it("keeps Create as the one primary action", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue({
      cloud: "aws",
      service: "notifications",
      displayName: "Amazon SNS",
      fields: [{ name: "name", label: "Name", type: "text", required: true }],
      filters: [],
      actions: ["list", "create", "inspect", "delete"],
      columns: [{ name: "name", label: "Name" }],
    });
    vi.mocked(listCloudResources).mockResolvedValue([]);
    renderTopics();

    await screen.findByRole("heading", { name: /No resources yet/ });
    const primary = document.querySelectorAll(".resource-table-tools .button.primary");
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveTextContent(/Create/);
  });
});

describe("DynamicResourceView message panel", () => {
  const azureStatus: CloudStatus = { ...cloudStatus, cloud: "azure" };
  const queueSchema = (withMessages: boolean): ServiceSchema => ({
    cloud: "azure",
    service: "queue",
    displayName: "Azure Queue Storage",
    fields: [],
    filters: [],
    actions: ["list", "inspect"],
    columns: [{ name: "name", label: "Queue name" }],
    capabilities: {
      resourceActions: [
        { name: "list", label: "List queues", enabled: true, status: "available" },
        ...(withMessages
          ? [{ name: "sendMessage" as const, label: "Send message", enabled: true, status: "available" as const }]
          : []),
      ],
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setAccountId(DEFAULT_ACCOUNT_ID);
    vi.mocked(listCloudResources).mockResolvedValue([
      { ...summary, id: "orders", name: "orders", cloud: "azure", service: "queue", type: "queue" },
    ]);
  });

  function renderQueue() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <DynamicResourceView
          cloud="azure"
          service="queue"
          serviceAvailability="available"
          cloudStatus={azureStatus}
          onOpenInfo={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }

  it("is offered on any service whose schema advertises sendMessage", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue(queueSchema(true));
    renderQueue();

    expect(await screen.findByText("Select a queue to send, receive, or clear its messages.")).toBeInTheDocument();
  });

  it("is not offered where the schema advertises no message verbs", async () => {
    vi.mocked(getServiceSchema).mockResolvedValue(queueSchema(false));
    renderQueue();

    await screen.findByText("orders");
    expect(screen.queryByText("Select a queue to send, receive, or clear its messages.")).not.toBeInTheDocument();
  });
});

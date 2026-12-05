import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {beforeEach, describe, expect, it, vi} from "vitest";

import {setPaymentCryptographyKeyReplication} from "@/api/cloudProxyClient";
import {PaymentCryptographyReplicationSection} from "@/components/PaymentCryptographyReplicationSection";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import {setRegion} from "@/lib/regionStore";
import type {CloudResource} from "@/types/resource";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";

vi.mock("@/api/cloudProxyClient", () => ({
  setPaymentCryptographyKeyReplication: vi.fn(),
}));

const setReplication = vi.mocked(setPaymentCryptographyKeyReplication);

const key: CloudResource = {
  id: "key/arn:aws:payment-cryptography:us-east-1:000000000000:key/abc",
  name: "key/abc",
  cloud: "aws",
  service: "paymentcryptography",
  type: "key",
  region: "us-east-1",
  createdAt: null,
  status: "CREATE_COMPLETE",
  metadata: {enabled: true, replicationRegions: ["us-east-2"]},
};

const replicationAvailable: CapabilitySchema<ResourceActionName> = {name: "setKeyReplication", label: "x", enabled: true, status: "available"};

function renderSection(
  resource: CloudResource | undefined,
  keyUnreadable?: boolean,
  replicationCapability: CapabilitySchema<ResourceActionName> | undefined = replicationAvailable,
) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidated: unknown[][] = [];
  client.invalidateQueries = vi.fn(async (filters: unknown) => {
    invalidated.push([filters]);
    return {status: "success", statusText: "", data: undefined, error: null} as never;
  }) as typeof client.invalidateQueries;

  const element = (current: CloudResource | undefined = resource) => (
    <QueryClientProvider client={client}>
      <PaymentCryptographyReplicationSection
        cloud="aws"
        resource={current}
        keyUnreadable={keyUnreadable}
        runtimeReachable={true}
        replicationCapability={replicationCapability}
      />
    </QueryClientProvider>
  );
  const view = render(element());
  return {invalidated, rerender: (next?: CloudResource) => view.rerender(element(next))};
}

describe("the replication of a payment key", () => {
  beforeEach(() => {
    setReplication.mockReset();
    setReplication.mockResolvedValue(undefined as never);
    setAccountId(DEFAULT_ACCOUNT_ID);
    setRegion(null);
  });

  it("replicates the key to the Region that is chosen", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));
    expect(setReplication.mock.calls[0][3]).toEqual({
      addReplicationRegions: ["us-west-2"],
      removeReplicationRegions: [],
    });
  });

  it("offers no replication change where the replication capability is blocked", async () => {
    const user = userEvent.setup();
    renderSection(key, false, {...replicationAvailable, enabled: false, status: "blocked", reason: "Not on this runtime"});

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    const replicate = screen.getByRole("button", {name: /Replicate to/i});
    const stop = screen.getByRole("button", {name: /Stop replicating to us-east-2/i});
    expect(replicate).toBeDisabled();
    expect(stop).toBeDisabled();
    await user.click(replicate);
    await user.click(stop);

    expect(setReplication).not.toHaveBeenCalled();
  });

  it("stops replicating to a Region that is taken away", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Stop replicating to us-east-2/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));
    expect(setReplication.mock.calls[0][3]).toEqual({
      addReplicationRegions: [],
      removeReplicationRegions: ["us-east-2"],
    });
  });

  it("does not ask for a Region the key is already replicated to", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-east-2");

    // The diff against the Regions the key holds is empty, so the request would
    // add and remove nothing, and the input would be cleared and the queries
    // refreshed for a write that never happened.
    expect(screen.getByRole("button", {name: /Replicate to/i})).toBeDisabled();

    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    expect(setReplication).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Region to replicate to")).toHaveValue("us-east-2");
  });

  it("sends the Region under the name the catalog knows it by", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "US-WEST-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));
    // A Region is kept under the name the catalog knows it by, and that is its
    // lower-case name, so the Region that was typed is folded before it is
    // compared with the Regions the key holds and before it is sent.
    expect(setReplication.mock.calls[0][3]).toEqual({
      addReplicationRegions: ["us-west-2"],
      removeReplicationRegions: [],
    });
  });

  it("does not ask for a Region the key holds, whatever its case", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "US-EAST-2");

    // The key is already replicated to us-east-2, so the diff against the
    // Regions it holds is empty and the request would add and remove
    // nothing.
    expect(screen.getByRole("button", {name: /Replicate to/i})).toBeDisabled();

    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    expect(setReplication).not.toHaveBeenCalled();
  });

  it("does not leave a change that failed on screen", async () => {
    const user = userEvent.setup();
    setReplication.mockRejectedValue(new Error("The Region is not one this key may be replicated to."));
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toBeDefined();

    // The change did not happen, so the panel shows the Regions the key holds
    // and not the Region the user asked for.
    await waitFor(() => expect(screen.queryByText("us-west-2")).toBeNull());
    expect(screen.getByText("us-east-2")).toBeDefined();
  });

  it("does not send a Region that failed again", async () => {
    const user = userEvent.setup();
    setReplication.mockRejectedValue(new Error("The Region is not one this key may be replicated to."));
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    await user.type(screen.getByLabelText("Region to replicate to"), "us-east-3");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(2));
    // The Region that failed is not in the request: the key never held it.
    expect(setReplication.mock.calls[1][3]).toEqual({
      addReplicationRegions: ["us-east-3"],
      removeReplicationRegions: [],
    });
  });

  it("shows a Region another client added", async () => {
    const user = userEvent.setup();
    const {rerender} = renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    // The key is read again, and it holds a Region another client added. The
    // draft does not hide it.
    rerender({
      ...key,
      metadata: {...key.metadata, replicationRegions: ["us-east-2", "us-west-2", "eu-west-1"]},
    });

    await waitFor(() => expect(screen.getByText("eu-west-1")).toBeDefined());
  });

  it("never takes away a Region the draft never had", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    // The detail has not caught up with the save yet, so the panel still shows
    // the Regions the key held when the draft began.
    await user.type(screen.getByLabelText("Region to replicate to"), "eu-west-1");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(2));

    // The Region that was added a moment ago is not one the draft never had,
    // so the second save does not take it away.
    const second = setReplication.mock.calls[1][3] as {
      addReplicationRegions: string[];
      removeReplicationRegions: string[];
    };
    expect(second.removeReplicationRegions).toEqual([]);
    expect(second.addReplicationRegions).toContain("eu-west-1");
  });

  it("takes away a Region it added a moment ago", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    await user.click(await screen.findByRole("button", {name: /Stop replicating to us-west-2/i}));

    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(2));
    expect(setReplication.mock.calls[1][3]).toEqual({
      addReplicationRegions: [],
      removeReplicationRegions: ["us-west-2"],
    });
  });

  it("refreshes the resource and the list of the account and region it saved in", async () => {
    const user = userEvent.setup();
    setRegion("us-east-2");
    const {invalidated} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Stop replicating to us-east-2/i}));

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    // The queries are scoped by the account and the region, so a key without
    // the region names none of them, and the refresh would reach nothing.
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      "us-east-2",
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).toContainEqual([
      "cloud-resources",
      DEFAULT_ACCOUNT_ID,
      "us-east-2",
      "aws",
      "paymentcryptography",
    ]);
  });

  it("refreshes the region the write was made in, not the one the user is in", async () => {
    const user = userEvent.setup();
    setRegion("us-east-2");
    let settle: () => void = () => {};
    setReplication.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const {invalidated, rerender} = renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    // The region is switched while the request is in flight, and the panel is
    // painted again, which is what a region switch does to the explorer.
    setRegion("eu-west-1");
    rerender();
    settle();

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      "us-east-2",
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).not.toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      "eu-west-1",
      "aws",
      "paymentcryptography",
      key.id,
    ]);
  });

  it("refreshes the queries the explorer holds", async () => {
    const user = userEvent.setup();
    setRegion("us-east-2");
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    // The explorer's own queries, keyed the way DynamicResourceView keys them.
    const listKey = ["cloud-resources", DEFAULT_ACCOUNT_ID, "us-east-2", "aws", "paymentcryptography", "", {}];
    const detailKey = ["cloud-resource", DEFAULT_ACCOUNT_ID, "us-east-2", "aws", "paymentcryptography", key.id];
    client.setQueryData(listKey, []);
    client.setQueryData(detailKey, key);

    render(
      <QueryClientProvider client={client}>
        <PaymentCryptographyReplicationSection
          cloud="aws"
          resource={key}
          runtimeReachable={true}
          replicationCapability={{name: "setKeyReplication", label: "x", enabled: true, status: "available"}}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", {name: /Stop replicating to us-east-2/i}));

    // The refresh reaches the queries the explorer holds, and not a key of the
    // same shape: the queries are scoped by the account and the region, so a
    // key without the region names none of them.
    await waitFor(() => expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true));
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
  });

  it("refreshes the account the write was made in, not the one the user is in", async () => {
    const user = userEvent.setup();
    let settle: () => void = () => {};
    setReplication.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const {invalidated, rerender} = renderSection(key);

    await user.type(screen.getByLabelText("Region to replicate to"), "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));
    await waitFor(() => expect(setReplication).toHaveBeenCalledTimes(1));

    // The account is switched while the request is in flight, and the panel is
    // painted again, which is what an account switch does to the explorer.
    setAccountId("111111111111");
    rerender();
    settle();

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      null,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).not.toContainEqual([
      "cloud-resource",
      "111111111111",
      null,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
  });

  it("closes the Region to replicate to while the save is pending", async () => {
    const user = userEvent.setup();
    let settle: () => void = () => {};
    setReplication.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    renderSection(key);

    const input = screen.getByLabelText("Region to replicate to");
    await user.type(input, "us-west-2");
    await user.click(screen.getByRole("button", {name: /Replicate to/i}));

    // The input is cleared when the save settles, so a Region typed while the
    // request is in flight would be wiped without a word.
    await waitFor(() => expect(input).toBeDisabled());
    settle();
  });

  it("points at the primary when the key is a replica", () => {
    renderSection({
      ...key,
      metadata: {enabled: true, multiRegionKeyType: "REPLICA", primaryRegion: "us-east-1"},
    });

    // A replica is answered with the kind of the key and its primary Region
    // alone: the Regions it is replicated to are its primary's, and the
    // service does not say them. The panel points at the primary.
    expect(screen.getByText(/This key is a replica of the key in us-east-1/)).toBeInTheDocument();
    expect(
      screen.getByText(/The Regions it is replicated to are the ones the key in us-east-1 holds/),
    ).toBeInTheDocument();
    // It does not claim that the primary is replicated nowhere.
    expect(screen.queryByText(/none reported/)).not.toBeInTheDocument();
    expect(screen.queryByText(/The key is replicated to no other Region/)).not.toBeInTheDocument();
    // And it offers no control, because a replica is read-only.
    expect(screen.queryByLabelText("Region to replicate to")).not.toBeInTheDocument();
  });

  it("says the Regions are unknown while the key has not been read", () => {
    renderSection(undefined);

    expect(screen.getByText(/has not been read yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/replicated to no other Region/i)).not.toBeInTheDocument();
  });

  it("says the Regions are unknown when the key could not be read", () => {
    renderSection(undefined, true);

    expect(screen.getByText(/could not be read/i)).toBeInTheDocument();
    expect(screen.queryByText(/replicated to no other Region/i)).not.toBeInTheDocument();
  });
});

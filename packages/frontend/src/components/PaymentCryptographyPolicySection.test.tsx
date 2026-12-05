import {act, fireEvent, render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {beforeEach, describe, expect, it, vi} from "vitest";

import {setPaymentCryptographyKeyPolicy} from "@/api/cloudProxyClient";
import {PaymentCryptographyPolicySection} from "@/components/PaymentCryptographyPolicySection";
import sectionSource from "@/components/PaymentCryptographyPolicySection.tsx?raw";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import {setRegion} from "@/lib/regionStore";
import type {CloudResource} from "@/types/resource";

vi.mock("@/api/cloudProxyClient", () => ({
  setPaymentCryptographyKeyPolicy: vi.fn(),
}));

const setPolicy = vi.mocked(setPaymentCryptographyKeyPolicy);

/** The region the explorer is in, which the keys it registers carry. */
const REGION = "us-east-1";

const POLICY = JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "Allow",
      Effect: "Allow",
      Principal: {AWS: "arn:aws:iam::111122223333:root"},
      Action: "kms:Decrypt",
      Resource: "*",
    },
  ],
});

const key: CloudResource = {
  id: "key/arn:aws:payment-cryptography:us-east-1:000000000000:key/abc",
  name: "key/abc",
  cloud: "aws",
  service: "paymentcryptography",
  type: "key",
  region: "us-east-1",
  createdAt: null,
  status: "CREATE_COMPLETE",
  metadata: {enabled: true, keyPolicy: POLICY},
};

function renderSection(
  resource: CloudResource | undefined,
  options: {
    keyUnreadable?: boolean;
    runtimeReachable?: boolean;
    /** The schema advertises no setKeyPolicy capability. */
    noCapability?: boolean;
    /** The refresh that follows a write does not answer until it is released. */
    refreshPending?: boolean;
  } = {},
) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidated: unknown[][] = [];
  const pendingRefreshes: Array<() => void> = [];
  client.invalidateQueries = vi.fn(async (filters: unknown) => {
    invalidated.push([filters]);
    if (options.refreshPending) {
      await new Promise<void>((resolve) => {
        pendingRefreshes.push(resolve);
      });
    }
    return {status: "success", statusText: "", data: undefined, error: null} as never;
  }) as typeof client.invalidateQueries;

  const view = (target: CloudResource | undefined, reachable = options.runtimeReachable ?? true) => (
    <QueryClientProvider client={client}>
      <PaymentCryptographyPolicySection
        cloud="aws"
        resource={target}
        keyUnreadable={options.keyUnreadable}
        runtimeReachable={reachable}
        policyCapability={options.noCapability ? undefined : {name: "setKeyPolicy", label: "x", enabled: true, status: "available"}}
      />
    </QueryClientProvider>
  );

  const {rerender} = render(view(resource));
  return {
    invalidated,
    // The refreshes that follow a write are answered.
    releaseRefresh: () => pendingRefreshes.splice(0).forEach((resolve) => resolve()),
    // The panel is rendered again by the view that holds it, so a section can
    // be painted twice, as an account switch paints it.
    rerender: (target: CloudResource | undefined = resource, reachable?: boolean) =>
      rerender(view(target, reachable)),
  };
}

describe("the policy of a payment key", () => {
  beforeEach(() => {
    setPolicy.mockReset();
    setPolicy.mockResolvedValue(undefined as never);
    setAccountId(DEFAULT_ACCOUNT_ID);
    setRegion(REGION);
  });

  it("attaches the policy the form holds", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Edit policy/i}));
    const editor = screen.getByLabelText("Key policy");
    fireEvent.change(editor, {target: {value: "{}"}});
    await user.click(screen.getByRole("button", {name: /Save policy/i}));

    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));
    expect(setPolicy.mock.calls[0][3]).toEqual({policy: "{}"});
  });

  it("removes the policy the key holds", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Remove policy/i}));

    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));
    expect(setPolicy.mock.calls[0][3]).toEqual({policy: ""});
  });

  it("refreshes the resource and the list of the account it saved in", async () => {
    const user = userEvent.setup();
    const {invalidated} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Remove policy/i}));

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    // The keys the explorer registers carry the region, so a key without it
    // refreshes nothing.
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).toContainEqual([
      "cloud-resources",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
    ]);
  });

  it("says the key holds no policy when it was read and holds none", () => {
    renderSection({...key, metadata: {enabled: true, keyPolicy: null}});

    expect(
      screen.getByText("No policy: the key is used only by the account that holds it."),
    ).toBeTruthy();
  });

  it("says the policy has not been read, rather than that the key holds none", () => {
    renderSection({...key, metadata: {enabled: true}});

    // The API owns the state: a row that never read a policy publishes none,
    // which is not the same as a key that was read and holds none.
    expect(screen.getByText("The policy has not been read yet.")).toBeTruthy();
    expect(
      screen.queryByText("No policy: the key is used only by the account that holds it."),
    ).toBeNull();
  });

  it("says the policy could not be read", () => {
    renderSection({...key, metadata: {enabled: true, keyPolicyUnavailable: true}});

    expect(screen.getByText("The policy could not be read.")).toBeTruthy();
    expect(
      screen.queryByText("No policy: the key is used only by the account that holds it."),
    ).toBeNull();
  });

  it("says the runtime does not support policies yet, rather than that the policy could not be read", () => {
    renderSection({...key, metadata: {enabled: true, keyPolicyUnsupported: true}});

    // A runtime that does not serve the operation is not a call that failed:
    // the operator can tell the two apart, and only one of them is something
    // they can wait for.
    expect(screen.getByText("The runtime does not support policies yet.")).toBeTruthy();
    expect(screen.queryByText("The policy could not be read.")).toBeNull();
    expect(
      screen.queryByText("No policy: the key is used only by the account that holds it."),
    ).toBeNull();
  });

  it("does not offer to write a policy on a runtime that does not support them", () => {
    renderSection({...key, metadata: {enabled: true, keyPolicyUnsupported: true}});

    // The write would be refused by the runtime, so the console does not offer
    // it.
    expect(screen.queryByRole("button", {name: /policy/i})).toBeNull();
    // The state is the one the API published, and not the one a policy that
    // was never read would give.
    expect(screen.getByText("The runtime does not support policies yet.")).toBeTruthy();
  });

  it("says the policy has not been read yet when the key is on its way", () => {
    renderSection(undefined);

    // Nothing was read, so the section must not speak of a policy it has not
    // seen, and it must not offer to change one either.
    expect(screen.getByText("The policy has not been read yet.")).toBeTruthy();
    expect(screen.queryByRole("button", {name: /policy/i})).toBeNull();
  });

  it("says the key could not be read, so its policy is unknown", () => {
    renderSection(undefined, {keyUnreadable: true});

    expect(screen.getByText("The key could not be read, so its policy is unknown.")).toBeTruthy();
    expect(screen.queryByRole("button", {name: /policy/i})).toBeNull();
  });

  it("refreshes the account the save was made in, not the account the user is in by then", async () => {
    let release: (() => void) | undefined;
    setPolicy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const {invalidated, rerender} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Edit policy/i}));
    fireEvent.change(screen.getByLabelText("Key policy"), {target: {value: "{}"}});
    await user.click(screen.getByRole("button", {name: /Save policy/i}));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));

    // The account is switched while the request is in flight, and the view is
    // painted again, which is what an account switch does.
    setAccountId("111122223333");
    rerender();

    await act(async () => {
      release?.();
    });

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    // The keys the explorer registers carry the region, so a key without it
    // refreshes nothing.
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).toContainEqual([
      "cloud-resources",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
    ]);
  });

  it("refreshes the account the removal was made in, not the account the user is in by then", async () => {
    let release: (() => void) | undefined;
    setPolicy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const {invalidated, rerender} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Remove policy/i}));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));

    setAccountId("111122223333");
    rerender();

    await act(async () => {
      release?.();
    });

    await waitFor(() => expect(invalidated.length).toBeGreaterThan(0));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    // The keys the explorer registers carry the region, so a key without it
    // refreshes nothing.
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).toContainEqual([
      "cloud-resources",
      DEFAULT_ACCOUNT_ID,
      REGION,
      "aws",
      "paymentcryptography",
    ]);
  });

  it("does not let a save start while a removal is in flight", async () => {
    let release: (() => void) | undefined;
    setPolicy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Remove policy/i}));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));

    // Two writes in flight at once: the one that lands last wins, and the
    // policy the key holds is whichever it was.
    expect(screen.getByRole("button", {name: /Edit policy/i})).toBeDisabled();

    await act(async () => {
      release?.();
    });
  });

  it("keeps a policy the user is writing when the key is read again", async () => {
    const user = userEvent.setup();
    const {rerender} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Attach a policy|Edit policy/i}));
    const editor = screen.getByLabelText("Key policy");
    fireEvent.change(editor, {target: {value: '{"Version":"2012-10-17","Statement":[]}'}});

    // The key is read again, and it holds another policy. The draft the user
    // is writing is theirs, and a refresh does not take it.
    rerender({...key, metadata: {...key.metadata, keyPolicy: '{"Version":"2012-10-17"}'}});

    await waitFor(() => {
      expect((screen.getByLabelText("Key policy") as HTMLTextAreaElement).value).toContain("Statement");
    });
  });

  it("does not offer to save while the runtime is not reachable", async () => {
    const user = userEvent.setup();
    const {rerender} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Attach a policy|Edit policy/i}));
    expect(screen.getByRole("button", {name: "Save policy"})).toBeEnabled();

    // The runtime goes away while the editor is open, so a save cannot
    // succeed.
    rerender(key, false);

    expect(screen.getByRole("button", {name: "Save policy"})).toBeDisabled();
  });

  it("does not offer a policy change where the schema advertises no policy capability", () => {
    renderSection(key, {noCapability: true});

    expect(screen.getByRole("button", {name: /Attach a policy|Edit policy/i})).toBeDisabled();
  });

  it("keeps the editor still while it saves", async () => {    let release: (() => void) | undefined;
    setPolicy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Edit policy/i}));
    fireEvent.change(screen.getByLabelText("Key policy"), {target: {value: "{}"}});
    await user.click(screen.getByRole("button", {name: /Save policy/i}));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));

    // The editor closes when the save succeeds, so an edit made during the
    // request would be lost without a word.
    expect(screen.getByLabelText("Key policy")).toBeDisabled();
    expect(screen.getByRole("button", {name: /Cancel/i})).toBeDisabled();

    await act(async () => {
      release?.();
    });
  });

  it("keeps the removal still until the key has been read back", async () => {
    let release: (() => void) | undefined;
    setPolicy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const {invalidated, releaseRefresh} = renderSection(key, {refreshPending: true});

    await user.click(screen.getByRole("button", {name: /Remove policy/i}));
    await waitFor(() => expect(setPolicy).toHaveBeenCalledTimes(1));
    await act(async () => {
      release?.();
    });

    // The removal is not finished until the key has been read back, so the
    // second refresh waits for the first: a write offered now would land over
    // a policy the console has not read.
    await waitFor(() => expect(invalidated.length).toBe(1));
    expect(screen.getByRole("button", {name: /Edit policy/i})).toBeDisabled();

    // Once the key has been read back, the controls are offered again. The
    // second refresh is asked for when the first is answered, so it is
    // answered in turn.
    await act(async () => {
      releaseRefresh();
    });
    await waitFor(() => expect(invalidated.length).toBe(2));
    await act(async () => {
      releaseRefresh();
    });
    await waitFor(() =>
      expect(screen.getByRole("button", {name: /Edit policy/i})).toBeEnabled(),
    );
  });

  it("says the failure of the write that failed", async () => {
    setPolicy.mockRejectedValue(new Error("The runtime refused the policy."));
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Edit policy/i}));
    fireEvent.change(screen.getByLabelText("Key policy"), {target: {value: "{}"}});
    await user.click(screen.getByRole("button", {name: /Save policy/i}));

    expect(await screen.findByRole("alert")).toHaveTextContent("The runtime refused the policy.");
  });

  it("does not keep the failure of an earlier write after a write that worked", async () => {
    setPolicy.mockRejectedValueOnce(new Error("The runtime refused the policy."));
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Edit policy/i}));
    fireEvent.change(screen.getByLabelText("Key policy"), {target: {value: "{}"}});
    await user.click(screen.getByRole("button", {name: /Save policy/i}));
    expect(await screen.findByRole("alert")).toHaveTextContent("The runtime refused the policy.");

    // The removal that works says nothing about the failure of the save.
    await user.click(screen.getByRole("button", {name: /Cancel/i}));
    await user.click(screen.getByRole("button", {name: /Remove policy/i}));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("reads the policy through the rule the console keeps in one place", () => {
    // The draft the editor opens with and the sentence the section picks read
    // the policy through one rule, so a name inherited from the prototype
    // cannot be the policy one of them holds and not the other's.
    expect(sectionSource).not.toMatch(/metadata\.keyPolicy\b/);
    expect(sectionSource).not.toMatch(/metadata\.keyPolicyUnavailable\b/);
    expect(sectionSource).not.toMatch(/metadata\.keyPolicyUnsupported\b/);
  });

  it("does not take a policy the prototype names for the policy the key holds", () => {
    const metadata = Object.create({keyPolicy: POLICY});
    renderSection({...key, metadata});

    // The API published no policy of its own, so the console knows of none.
    expect(screen.getByText("The policy has not been read yet.")).toBeTruthy();
    expect(screen.queryByRole("button", {name: /policy/i})).toBeNull();
  });
});

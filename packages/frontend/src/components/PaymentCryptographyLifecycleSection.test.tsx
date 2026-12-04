import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {beforeEach, describe, expect, it, vi} from "vitest";

import {setPaymentCryptographyKeyUsage} from "@/api/cloudProxyClient";
import {PaymentCryptographyLifecycleSection} from "@/components/PaymentCryptographyLifecycleSection";
import {DEFAULT_ACCOUNT_ID, setAccountId} from "@/lib/accountStore";
import type {CloudResource} from "@/types/resource";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";

vi.mock("@/api/cloudProxyClient", () => ({
  setPaymentCryptographyKeyUsage: vi.fn(),
}));

const setUsage = vi.mocked(setPaymentCryptographyKeyUsage);

const key: CloudResource = {
  id: "key/arn:aws:payment-cryptography:us-east-1:000000000000:key/abc",
  name: "key/abc",
  cloud: "aws",
  service: "paymentcryptography",
  type: "key",
  region: "us-east-1",
  createdAt: null,
  status: "CREATE_COMPLETE",
  metadata: {enabled: true},
};

const usageCapability: CapabilitySchema<ResourceActionName> = {
  name: "setKeyUsage",
  label: "Enable or disable key",
  enabled: true,
  status: "available",
  runtimeRequired: true,
};

function renderSection(
  resource: CloudResource | undefined,
  options: {keyUnreadable?: boolean; usageCapability?: CapabilitySchema<ResourceActionName> | null} = {},
) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidated: unknown[][] = [];
  client.invalidateQueries = vi.fn(async (filters: unknown) => {
    invalidated.push([filters]);
    return {status: "success", statusText: "", data: undefined, error: null} as never;
  }) as typeof client.invalidateQueries;

  render(
    <QueryClientProvider client={client}>
      <PaymentCryptographyLifecycleSection
        cloud="aws"
        resource={resource}
        keyUnreadable={options.keyUnreadable}
        runtimeReachable={true}
        usageCapability={options.usageCapability === null ? undefined : (options.usageCapability ?? usageCapability)}
      />
    </QueryClientProvider>,
  );
  return {invalidated};
}

describe("the usage of a payment key", () => {
  beforeEach(() => {
    setUsage.mockReset();
    setUsage.mockResolvedValue(undefined as never);
    setAccountId(DEFAULT_ACCOUNT_ID);
  });

  it("disables a key that is in use", async () => {
    const user = userEvent.setup();
    renderSection(key);

    await user.click(screen.getByRole("button", {name: /Disable key/i}));

    await waitFor(() => expect(setUsage).toHaveBeenCalledTimes(1));
    expect(setUsage.mock.calls[0][3]).toEqual({enabled: false});
  });

  it("enables a key that is not in use", async () => {
    const user = userEvent.setup();
    renderSection({...key, metadata: {enabled: false}});

    await user.click(screen.getByRole("button", {name: /Enable key/i}));

    await waitFor(() => expect(setUsage).toHaveBeenCalledTimes(1));
    expect(setUsage.mock.calls[0][3]).toEqual({enabled: true});
  });

  it("refreshes the resource and the list of the account it saved in", async () => {
    const user = userEvent.setup();
    const {invalidated} = renderSection(key);

    await user.click(screen.getByRole("button", {name: /Disable key/i}));

    await waitFor(() => expect(invalidated.length).toBe(2));
    const keys = invalidated.map(([filters]) => (filters as {queryKey: unknown[]}).queryKey);
    expect(keys).toContainEqual([
      "cloud-resource",
      DEFAULT_ACCOUNT_ID,
      null,
      "aws",
      "paymentcryptography",
      key.id,
    ]);
    expect(keys).toContainEqual([
      "cloud-resources",
      DEFAULT_ACCOUNT_ID,
      null,
      "aws",
      "paymentcryptography",
    ]);
  });

  it("offers no control for a key pending deletion and says so", () => {
    renderSection({
      ...key,
      status: "DELETE_PENDING",
      metadata: {
        enabled: false,
        deletePendingTimestamp: "2026-12-11T10:09:00.000Z",
        usageStartTimestamp: "2026-12-04T10:09:00.000Z",
      },
    });

    // The service refuses StartKeyUsage and StopKeyUsage for a key pending
    // deletion, so the key's Enabled false is not an offer to enable it.
    expect(screen.getByText(/pending deletion/)).toBeDefined();
    expect(screen.getByText(/deleted after 2026-12-11T10:09:00.000Z/)).toBeDefined();
    expect(screen.queryByText(/The key is disabled/)).toBeNull();
    expect(screen.queryByText(/In use since/)).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
  });

  it("says a key is pending deletion when the service gave no date", () => {
    renderSection({...key, status: "DELETE_PENDING", metadata: {enabled: false}});

    expect(screen.getByText(/pending deletion/)).toBeDefined();
    expect(screen.queryByText(/deleted after/)).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("says the usage is unknown when the service did not say whether the key may be used", () => {
    renderSection({...key, metadata: {}});

    // The API publishes the key's Enabled, so a key it said nothing about is
    // neither in use nor out of use: the console does not work the state out
    // for itself.
    expect(screen.getByText(/did not say whether the key may be used/)).toBeDefined();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("says the usage is unknown when the key could not be read", () => {
    renderSection(undefined, {keyUnreadable: true});

    expect(screen.getByText(/could not be read/)).toBeDefined();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("says the usage is unknown while the key has not been read", () => {
    renderSection(undefined);

    expect(screen.getByText(/has not been read/)).toBeDefined();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("offers no control when the schema does not advertise key usage", () => {
    renderSection(key, {usageCapability: null});

    expect(screen.getByText(/The key may be used/)).toBeDefined();
    expect(screen.queryByRole("button", {name: /Disable key/})).toBeNull();
    expect(screen.queryByRole("button", {name: /Enable key/})).toBeNull();
  });

  it("disables the control while the capability is blocked", () => {
    renderSection(key, {
      usageCapability: {
        ...usageCapability,
        enabled: false,
        status: "blocked",
        reason: "Start the selected runtime before using this action.",
      },
    });

    const button = screen.getByRole("button", {name: /Disable key/});
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("title")).toBe("Start the selected runtime before using this action.");
  });
});

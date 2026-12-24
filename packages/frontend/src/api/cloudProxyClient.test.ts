import {afterEach, describe, expect, it, vi} from "vitest";

import {
  createCloudResource,
  deleteCloudResource,
  setPaymentCryptographyKeyPolicy,
  setPaymentCryptographyKeyReplication,
  setPaymentCryptographyKeyUsage,
} from "./cloudProxyClient";

/**
 * The bodies the payment cryptography requests carry.
 *
 * <p>The bodies are the contract with the API, so the checks here are the ones
 * the compiler makes: a body that names a member the API does not read is a
 * mistake at the place it is written, and a body of an unchecked shape is one
 * that only fails at runtime, with the server's own message.
 */
describe("the bodies the payment cryptography requests carry", () => {
  it("names the member the usage request carries", () => {
    const call = () =>
      setPaymentCryptographyKeyUsage("aws", "paymentcryptography", "key/abc", {
        // @ts-expect-error the request says whether the key may be used
        enable: true,
      });

    expect(call).toBeInstanceOf(Function);
  });

  it("names the members the replication request carries", () => {
    const call = () =>
      setPaymentCryptographyKeyReplication("aws", "paymentcryptography", "key/abc", {
        // @ts-expect-error the request names the Regions to add and to remove
        replicationRegions: ["us-east-2"],
      });

    expect(call).toBeInstanceOf(Function);
  });

  it("names the member the policy request carries", () => {
    const call = () =>
      setPaymentCryptographyKeyPolicy("aws", "paymentcryptography", "key/abc", {
        // @ts-expect-error the request says what the policy is
        document: "{}",
      });

    expect(call).toBeInstanceOf(Function);
  });
});

describe("the budget an EKS mutation waits for", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits past the default budget for a delayed create", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          setTimeout(
            () =>
              resolve(
                new Response(JSON.stringify({ id: "demo", name: "demo", cloud: "aws", service: "k8s" }), {
                  status: 201,
                  headers: { "content-type": "application/json" },
                }),
              ),
            73_000,
          );
        }),
    );

    const created = createCloudResource("aws", "k8s", { name: "demo" });
    await vi.advanceTimersByTimeAsync(73_000);

    await expect(created).resolves.toMatchObject({ id: "demo" });
  });

  it("waits past the default budget for a delayed delete", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          setTimeout(() => resolve(new Response(null, { status: 204 })), 30_000);
        }),
    );

    const deleted = deleteCloudResource("aws", "k8s", "demo");
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(deleted).resolves.toBeUndefined();
  });
});

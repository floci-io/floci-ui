import {describe, expect, it} from "vitest";

import {aliasNamesOf, isPaymentKey, publishedPolicy} from "@/lib/paymentCryptography";
import type {CloudResource} from "@/types/resource";

describe("the policy the API published", () => {
  it("is the policy the key holds", () => {
    expect(publishedPolicy({keyPolicy: '{"Version":"2012-10-17"}'})).toEqual({
      state: "held",
      policy: '{"Version":"2012-10-17"}',
    });
  });

  it("is none where the API published that the key holds none", () => {
    expect(publishedPolicy({keyPolicy: null})).toEqual({state: "none"});
  });

  it("is not published where the API published no policy at all", () => {
    expect(publishedPolicy({})).toEqual({state: "not-read"});
    expect(publishedPolicy(undefined)).toEqual({state: "not-read"});
  });

  it("is unreadable where the API published that the read failed", () => {
    expect(publishedPolicy({keyPolicyUnavailable: true})).toEqual({state: "unreadable"});
  });

  it("is unsupported where the API published that the runtime has no policy", () => {
    expect(publishedPolicy({keyPolicyUnsupported: true})).toEqual({state: "unsupported"});
  });

  it("is not a name inherited from the prototype", () => {
    // A name inherited from the prototype is not a state the API published, so
    // a key that holds no policy does not hold the one the prototype names.
    const metadata = Object.create({
      keyPolicy: '{"Version":"2012-10-17"}',
      keyPolicyUnavailable: true,
      keyPolicyUnsupported: true,
    });

    expect(publishedPolicy(metadata)).toEqual({state: "not-read"});
  });

  it("is not read as one where the API published a name that is not a state", () => {
    // A policy that is neither the document nor an explicit none is a state the
    // API did not publish, so the console does not read it as one.
    expect(publishedPolicy({keyPolicy: 42})).toEqual({state: "not-read"});
    expect(publishedPolicy({keyPolicy: undefined})).toEqual({state: "not-read"});
  });

  it("is not read as a failure where the API published a flag that is not set", () => {
    expect(publishedPolicy({keyPolicyUnavailable: false})).toEqual({state: "not-read"});
    expect(publishedPolicy({keyPolicyUnsupported: false})).toEqual({state: "not-read"});
  });
});

const key: CloudResource = {
  id: "key/arn:aws:payment-cryptography:us-east-1:000000000000:key/abc",
  name: "arn:aws:payment-cryptography:us-east-1:000000000000:key/abc",
  cloud: "aws",
  service: "paymentcryptography",
  type: "key",
  region: "us-east-1",
  createdAt: null,
  status: "CREATE_COMPLETE",
  metadata: {},
};

describe("the names a payment key was given", () => {
  it("are the ones the API published", () => {
    expect(aliasNamesOf({...key, metadata: {aliasNames: ["alias/card-cvk"]}})).toEqual([
      "alias/card-cvk",
    ]);
  });

  it("are none when the key has none", () => {
    expect(aliasNamesOf(key)).toEqual([]);
  });

  it("are none when the API published something that is not a list", () => {
    expect(aliasNamesOf({...key, metadata: {aliasNames: "alias/card-cvk" as never}})).toEqual([]);
  });

  it("are none when the name is inherited from the prototype", () => {
    // A name inherited from the prototype is not a state the API published.
    const metadata = Object.create({aliasNames: ["alias/inherited"]});
    expect(aliasNamesOf({...key, metadata})).toEqual([]);
  });
});

describe("a payment key", () => {
  it("is a resource of the payment cryptography service", () => {
    expect(isPaymentKey(key)).toBe(true);
  });

  it("is not an alias", () => {
    expect(isPaymentKey({...key, type: "alias"})).toBe(false);
  });
});

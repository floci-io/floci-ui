import {describe, expect, it} from "vitest";

import {displayNameOf, namesLabel, namesOf, namesUnavailableOf, optionLabelOf} from "@/lib/displayName";
import type {CloudResource} from "@/types/resource";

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

describe("the names a resource is known by", () => {
  it("are the ones the API published", () => {
    expect(namesOf({...key, metadata: {names: ["alias/card-cvk"]}})).toEqual(["alias/card-cvk"]);
  });

  it("are every one of them", () => {
    expect(namesOf({...key, metadata: {names: ["alias/a", "alias/b"]}})).toEqual([
      "alias/a",
      "alias/b",
    ]);
  });

  it("are none when the resource has none", () => {
    expect(namesOf(key)).toEqual([]);
    expect(namesOf(undefined)).toEqual([]);
  });

  it("are none when the API published something that is not a list", () => {
    expect(namesOf({...key, metadata: {names: "alias/card-cvk" as never}})).toEqual([]);
  });

  it("are none when the name is inherited from the prototype", () => {
    // A name inherited from the prototype is not a state the API published.
    const metadata = Object.create({names: ["alias/inherited"]});
    expect(namesOf({...key, metadata})).toEqual([]);
  });
});

describe("the name a resource is known by", () => {
  it("is the name it was given, with its own name beside it", () => {
    // A key that an alias names and the alias itself are two resources, so the
    // label of one does not read as the label of the other.
    expect(displayNameOf({...key, metadata: {names: ["alias/card-cvk"]}})).toBe(
      `alias/card-cvk · ${key.name}`,
    );
  });

  it("is every name it was given", () => {
    expect(displayNameOf({...key, metadata: {names: ["alias/a", "alias/b"]}})).toBe(
      `alias/a, alias/b · ${key.name}`,
    );
  });

  it("is the name it was given when that is its own name", () => {
    const alias = {...key, name: "alias/card-cvk"};
    expect(displayNameOf({...alias, metadata: {names: ["alias/card-cvk"]}})).toBe("alias/card-cvk");
  });

  it("is its own name when it was given none", () => {
    expect(displayNameOf(key)).toBe(key.name);
  });

  it("is its own id when it has no name either", () => {
    expect(displayNameOf({...key, name: ""})).toBe(key.id);
  });

  it("says the name is unknown when the names could not be read", () => {
    // The names are unknown rather than none, so the console says so rather
    // than showing the identity as if it were the name.
    const unread = {...key, metadata: {namesUnavailable: true}};
    expect(displayNameOf(unread)).toBe(`name unknown · ${key.name}`);
    expect(namesUnavailableOf(unread)).toBe(true);
    expect(namesUnavailableOf(key)).toBe(false);
  });

  it("offers an unknown name in a choice as an unknown one", () => {
    const unread = {...key, metadata: {namesUnavailable: true}};
    expect(optionLabelOf(unread)).toBe(`name unknown · ${key.name}`);
  });

  it("is the name a choice is offered under, with the identity beside it", () => {
    const named = {...key, metadata: {names: ["alias/card-cvk"]}};
    expect(optionLabelOf(named)).toBe(`alias/card-cvk · ${key.name}`);
    expect(optionLabelOf(named, ["AES_256"])).toBe(`alias/card-cvk · AES_256 · ${key.name}`);
  });

  it("is the identity a choice is offered under when the resource has no name", () => {
    expect(optionLabelOf(key)).toBe(key.name);
    expect(optionLabelOf(key, ["AES_256"])).toBe(`AES_256 · ${key.name}`);
  });

  it("does not name an identity that is one of the names again", () => {
    // The identity is beside the names only when it is not one of them, so an
    // alias that names a key is not shown under its name twice.
    const alias = {...key, name: "alias/card-cvk", metadata: {names: ["alias/card-cvk"]}};
    expect(optionLabelOf(alias)).toBe("alias/card-cvk");
    expect(displayNameOf(alias)).toBe("alias/card-cvk");
  });

  it("is a name trimmed, so the value that is checked is the value that is shown", () => {
    expect(namesOf({...key, metadata: {names: [" alias/a ", "alias/a", "  "]}})).toEqual([
      "alias/a",
    ]);
  });
});

describe("the names of a resource as one label", () => {
  it("joins them the same way everywhere", () => {
    expect(namesLabel(["alias/a", "alias/b"])).toBe("alias/a, alias/b");
    expect(namesLabel([])).toBe("");
  });
});

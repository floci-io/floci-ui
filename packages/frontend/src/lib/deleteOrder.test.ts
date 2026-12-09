import type { CloudResource } from "@/types/resource";
import { deleteWaves } from "@/lib/deleteOrder";

const resource = (id: string) => ({ id }) as CloudResource;
const ids = (waves: CloudResource[][]) => waves.map((wave) => wave.map((item) => item.id));

describe("deleteWaves", () => {
  it("deletes tables before the dataset that holds them", () => {
    expect(ids(deleteWaves([resource("sales"), resource("sales/orders"), resource("sales/items")]))).toEqual([
      ["sales/orders", "sales/items"],
      ["sales"],
    ]);
  });

  it("keeps unrelated resources in a single wave", () => {
    expect(ids(deleteWaves([resource("a"), resource("b/c"), resource("ab")]))).toEqual([["a", "b/c", "ab"]]);
  });

  it("does not treat a shared name prefix as a parent", () => {
    expect(ids(deleteWaves([resource("sales"), resource("sales2/orders")]))).toEqual([["sales", "sales2/orders"]]);
  });

  it("returns no waves for an empty selection", () => {
    expect(deleteWaves([])).toEqual([]);
  });
});

  it("orders opaque parent relationships through every selected level", () => {
    const parent = {...resource('parent'), metadata: {}};
    const child = {...resource('child'), metadata: {parentId: 'parent'}};
    const grandchild = {...resource('grandchild'), metadata: {parentId: 'child'}};
    expect(ids(deleteWaves([parent, child, grandchild]))).toEqual([['grandchild'], ['child'], ['parent']]);
  });
  it("orders OCI subnets before their VCN without relying on OCID prefixes", () => {
    const vcn = {...resource('ocid1.vcn.parent'), metadata: {}};
    const subnet = {...resource('ocid1.subnet.child'), metadata: {vcnId: vcn.id}};
    expect(ids(deleteWaves([vcn, subnet]))).toEqual([[subnet.id], [vcn.id]]);
  });
  it("orders nested slash identities through every selected level", () => {
    expect(ids(deleteWaves([resource('a'), resource('a/b'), resource('a/b/c')]))).toEqual([['a/b/c'], ['a/b'], ['a']]);
  });

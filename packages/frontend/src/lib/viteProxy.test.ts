import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe, expect, it} from "vitest";

/**
 * The API tells a write of the console's own from a write of another origin by
 * the host the request was sent to. The dev proxy stands between the browser
 * and the API, so a proxy that names itself instead of the browser's host
 * makes the API refuse the console's own key writes, and a console opened by
 * another name is refused every one of them.
 */
describe("the dev proxy of the API", () => {
  it("keeps the host the browser sent", () => {
    const config = readFileSync(resolve(process.cwd(), "vite.config.ts"), "utf8");
    expect(config).not.toMatch(/changeOrigin:\s*true/);
  });
});

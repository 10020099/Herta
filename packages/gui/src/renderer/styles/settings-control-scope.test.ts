import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = (() => {
  const rel = "src/renderer/styles/reference-ux.css";
  for (const base of [".", "packages/gui"]) {
    const path = resolve(process.cwd(), base, rel);
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  throw new Error("reference-ux.css not found");
})();

/** Track CSS block nesting after comments are stripped. This intentionally
 *  checks at-rule ancestry too: a normal Settings rule must not be trapped in
 *  a preceding component rule or a reduced-motion media query. */
function parentBlocksFor(selector: string): string[] {
  const source = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const stack: string[] = [];
  const targetParents: string[][] = [];
  const token = /([^{}]+)\{|\}/g;
  for (const match of source.matchAll(token)) {
    if (match[0] === "}") {
      stack.pop();
      continue;
    }
    const header = (match[1] ?? "").trim();
    const selectors = header.split(",").map((part) => part.trim());
    if (selectors.includes(selector)) targetParents.push([...stack]);
    stack.push(header);
  }
  if (targetParents.length !== 1) {
    throw new Error(
      `${selector}: expected one CSS rule, found ${targetParents.length}`,
    );
  }
  return targetParents[0] ?? [];
}

describe("fork Settings controls have top-level theme rules", () => {
  it("keeps each custom control selector outside the preceding component/media block", () => {
    for (const selector of [
      ".settings-content .rules-file-item",
      ".settings-content .mcp-server-summary",
      ".settings-content .provider-models-fetch",
    ]) {
      expect(parentBlocksFor(selector), selector).toEqual([]);
    }
  });
});

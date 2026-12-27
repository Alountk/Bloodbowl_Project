// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");

describe("keyboard focus", () => {
  it("draws a two-tone ring that stands out on both dark and light grounds", () => {
    const rule = /:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("outline: 2px solid var(--color-navy)");
    expect(rule).toContain("box-shadow: 0 0 0 2px var(--color-panel)");
  });
});

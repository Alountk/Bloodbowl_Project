import { describe, expect, it } from "vitest";

import { defaultFlowVersion } from "./matchFlow";

describe("defaultFlowVersion", () => {
  it.each([
    ["2", 2],
    ["1", 1],
    [undefined, 1],
    ["", 1],
    ["3", 1],
    ["v2", 1],
    [" 2", 1],
  ])("MATCH_FLOW=%j gives version %i", (value, expected) => {
    expect(defaultFlowVersion({ MATCH_FLOW: value })).toBe(expected);
  });
});

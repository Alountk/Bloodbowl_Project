import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Class pairs that were measured below WCAG AA (4.5:1) on this app's grounds. */
function sources(dir: string): string[] {
  return readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /(?<!\.test|\.stories)\.tsx$/.test(entry.name) ? [path] : [];
  });
}

const lines = ["app", "components", "features"].flatMap(sources).flatMap((path) =>
  readFileSync(join(process.cwd(), path), "utf8")
    .split("\n")
    .map((text, index) => ({ at: `${path}:${index + 1}`, text })),
);

const offenders = (matches: (text: string) => boolean) =>
  lines.filter(({ text }) => matches(text)).map(({ at }) => at);

describe("text contrast", () => {
  it("uses no light grey for text, except on disabled controls (2.6:1 on white)", () => {
    expect(
      offenders(
        (text) =>
          /(?<![\w:-])text-(slate-400|\[#94a3b8\])/.test(text) && !/cursor-not-allowed/.test(text),
      ),
    ).toEqual([]);
  });

  it("puts no white text on green-600 (3.3:1)", () => {
    expect(offenders((text) => /bg-green-600(?![\w/-])/.test(text) && /text-white/.test(text))).toEqual(
      [],
    );
  });

  it.each([
    ["features/landing/Landing.tsx", "<footer"],
    ["features/dashboard/Dashboard.tsx", "Your league at a glance."],
    ["features/dashboard/DashboardV2.tsx", "Your league at a glance."],
  ])("keeps %s (%s) above 4.5:1", (file, marker) => {
    const line = readFileSync(join(process.cwd(), file), "utf8")
      .split("\n")
      .find((text) => text.includes(marker));
    expect(line).toBeDefined();
    expect(line).not.toContain("text-slate-500");
  });
});

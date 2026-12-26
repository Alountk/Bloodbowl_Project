// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const compose = readFileSync(path.resolve(__dirname, "../docker-compose.yml"), "utf8").replace(
  /\r\n/g,
  "\n",
);

/** The `web:` service block, up to the next service. */
const web = /^ {2}web:\n((?:(?: {4}.*)?\n)+)/m.exec(compose)?.[1] ?? "";

describe("web service health check", () => {
  it("probes readiness on the port the server actually listens on", () => {
    expect(web).toContain("healthcheck:");
    expect(web).toContain("/api/health/ready");
    expect(web).toContain("process.env.PORT");
  });

  it("quotes the inline script, whose colons YAML would otherwise read as a mapping", () => {
    expect(web).toMatch(/^ {8}- 'fetch\([^']*\)'$/m);
  });
});

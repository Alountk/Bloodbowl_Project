// @vitest-environment node
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const read = (file: string) =>
  readFileSync(path.resolve(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");

/** The last build stage: the image that `web` runs. */
const runner = read("Dockerfile").split(/^FROM /m).find((stage) => /^\S+ AS runner\n/.test(stage)) ?? "";

/** The exec-form command of the runner's HEALTHCHECK instruction. */
function probeCommand(): string[] {
  const match = /^HEALTHCHECK (?:.*\\\n)*?\s*CMD (\[.*\])$/m.exec(runner);
  expect(match, "exec-form HEALTHCHECK in the runner stage").not.toBeNull();
  return JSON.parse(match![1]) as string[];
}

let server: Server | undefined;
afterEach(() => server?.close());

/** Runs the image's probe against a stub server and returns its exit code. */
async function probe(status: number | "down"): Promise<{ code: number; url?: string }> {
  const [bin, ...args] = probeCommand();
  expect(bin).toBe("node");
  let url: string | undefined;
  server = createServer((req, res) => {
    url = req.url;
    res.writeHead(status === "down" ? 500 : status).end();
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  if (status === "down") await new Promise((done) => server!.close(done));
  const code = await new Promise<number>((done) => {
    execFile(process.execPath, args, { env: { ...process.env, PORT: String(port) } }, (error) =>
      done(error ? Number(error.code) : 0),
    );
  });
  return { code, url };
}

describe("web image health check", () => {
  it("is healthy when the readiness probe answers 200 on $PORT", async () => {
    expect(await probe(200)).toEqual({ code: 0, url: "/api/health/ready" });
  });

  it("is unhealthy when the readiness probe answers 503", async () => {
    expect((await probe(503)).code).toBe(1);
  });

  it("is unhealthy when nothing listens", async () => {
    expect((await probe("down")).code).toBe(1);
  });

  it("is not overridden by the compose file", () => {
    expect(read("docker-compose.yml")).not.toContain("/api/health/ready");
  });
});

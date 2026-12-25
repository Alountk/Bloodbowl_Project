// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A cancelled run on `main` leaves a merge unpublished or half deployed, so the
 * concurrency settings are pinned here against the real workflow file.
 */
const workflow = readFileSync(
  path.resolve(__dirname, "../.github/workflows/docker-publish.yml"),
  "utf8",
).replace(/\r\n/g, "\n");

type Context = { workflow: string; ref: string; event_name: "push" | "pull_request" };

/** The top-level `concurrency:` mapping, without comments. */
function concurrency(): Record<string, string> {
  const block = /^concurrency:\n((?:[ \t]+.*\n)+)/m.exec(workflow);
  if (!block) throw new Error("no top-level concurrency block");
  return Object.fromEntries(
    block[1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon), line.slice(colon + 1).trim()];
      }),
  );
}

/**
 * Evaluates the small subset of GitHub expressions these settings use and
 * throws on anything else, so an unsupported rewrite cannot pass unnoticed.
 */
function evaluate(expression: string, github: Context): string | boolean {
  const source = expression.trim();
  if (source === "true") return true;
  if (source === "false") return false;
  const comparison = /^github\.(\w+) (==|!=) '([^']*)'$/.exec(source);
  if (comparison) {
    const [, key, operator, literal] = comparison;
    const equal = lookup(key, github) === literal;
    return operator === "==" ? equal : !equal;
  }
  const property = /^github\.(\w+)$/.exec(source);
  if (property) return lookup(property[1], github);
  throw new Error(`unsupported expression: ${source}`);
}

function lookup(key: string, github: Context): string {
  if (!(key in github)) throw new Error(`unknown context property: github.${key}`);
  return github[key as keyof Context];
}

/** Renders a YAML value that may contain `${{ }}` placeholders. */
function render(value: string, github: Context): string {
  return value.replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) =>
    String(evaluate(expression, github)),
  );
}

const run = (event_name: Context["event_name"], ref: string): Context => ({
  workflow: "Docker Publish",
  event_name,
  ref,
});

const cancels = (github: Context) => render(concurrency()["cancel-in-progress"], github) === "true";
const group = (github: Context) => render(concurrency().group, github);

const mainPush = run("push", "refs/heads/main");
const pullRequest = run("pull_request", "refs/pull/487/merge");

describe("Docker Publish concurrency: normal cases", () => {
  it("lets a running publish on main finish when another merge arrives", () => {
    expect(cancels(mainPush)).toBe(false);
  });

  it("cancels the superseded run when a pull request gets a new push", () => {
    expect(cancels(pullRequest)).toBe(true);
  });
});

describe("Docker Publish concurrency: edge cases", () => {
  it("queues main runs in one group, so an older commit cannot deploy after a newer one", () => {
    expect(group(mainPush)).toBe(group(run("push", "refs/heads/main")));
    expect(group(mainPush)).toBe("Docker Publish-refs/heads/main");
  });

  it("keeps each pull request in its own group", () => {
    expect(group(pullRequest)).not.toBe(group(run("pull_request", "refs/pull/488/merge")));
  });

  it("never lets a pull request run share the group of main", () => {
    expect(group(pullRequest)).not.toBe(group(mainPush));
  });

  it("still cancels for a pull request whose ref mentions main", () => {
    expect(cancels(run("pull_request", "refs/pull/main/merge"))).toBe(true);
  });

  it("is only triggered by pull requests and pushes to main", () => {
    const triggers = /^on:\n((?:[ \t]+.*\n)+)/m.exec(workflow)?.[1] ?? "";
    expect(triggers.match(/^ {2}\w+/gm)?.map((name) => name.trim())).toEqual(["pull_request", "push"]);
    expect(triggers).toMatch(/push:\n {4}branches: \[main\]/);
  });
});

/** Each job id with its `timeout-minutes`, or `undefined` when it sets none. */
function jobTimeouts(): Record<string, number | undefined> {
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + "\njobs:\n".length);
  const blocks = jobs.split(/^(?= {2}[\w-]+:\n)/m).filter((block) => /^ {2}[\w-]+:\n/.test(block));
  return Object.fromEntries(
    blocks.map((block) => {
      const id = block.slice(2, block.indexOf(":"));
      // Four spaces: the job's own setting, not one of a step's.
      const minutes = /^ {4}timeout-minutes: (\d+)$/m.exec(block)?.[1];
      return [id, minutes === undefined ? undefined : Number(minutes)];
    }),
  );
}

describe("Docker Publish job time limits", () => {
  it("reads every job of the workflow", () => {
    expect(Object.keys(jobTimeouts())).toEqual([
      "test",
      "e2e",
      "e2e-auth",
      "storybook",
      "docker-validate",
      "docker",
      "deploy",
    ]);
  });

  it("limits every job, so a hung one cannot hold the queue for GitHub's six hours", () => {
    const unlimited = Object.entries(jobTimeouts()).filter(([, minutes]) => !minutes);
    expect(unlimited.map(([id]) => id)).toEqual([]);
  });

  // Floors are roughly the longest healthy run seen, with room for a slow day.
  it.each([
    ["test", 10],
    ["e2e", 8],
    ["e2e-auth", 30],
    ["storybook", 5],
    ["docker-validate", 15],
    ["docker", 15],
    ["deploy", 15],
  ])("gives %s at least %i minutes and at most 30", (id, floor) => {
    const minutes = jobTimeouts()[id];
    expect(minutes).toBeGreaterThanOrEqual(floor);
    expect(minutes).toBeLessThanOrEqual(30);
  });
});

/**
 * Which match flow a live match follows. Version 2 is the guided flow built
 * from the demo; version 1 is the previous one. The version is fixed when the
 * LiveMatch row is created, so both coaches always see the same flow.
 * Setup and rollback: docs/match-flow-v2.md.
 */
export type MatchFlowVersion = 1 | 2;

/** The version for new matches: `MATCH_FLOW=2` opts in, anything else is 1. */
export function defaultFlowVersion(
  env: Record<string, string | undefined> = process.env,
): MatchFlowVersion {
  return env.MATCH_FLOW === "2" ? 2 : 1;
}

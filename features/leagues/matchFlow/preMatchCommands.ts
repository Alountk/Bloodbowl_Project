import { getStarPlayer, inducementsConfirmed } from "@/lib/rules/inducements";

import type { PreMatchCommit } from "../actaPreMatchWizard";
import type { LiveCommand, LiveMatchView } from "../api";

/**
 * The demo pre-match wizard's commits → the live commands the server accepts
 * today (match-flow-v2, S3). Pure; the caller sends the commands ONE BY ONE, in
 * order (each write is seq-guarded) and refreshes the state between commits.
 */

export interface PreMatchCommandContext {
  viewerSide: "home" | "away";
  live: Partial<Pick<LiveMatchView, "inducements" | "inducementPlan" | "prayerRolls">>;
}

export type UnsupportedReason =
  /** Nothing on the server records it. */
  | "no-server-state"
  /** The server rolls it itself inside `begin`; a coach cannot send it. */
  | "server-rolls-at-begin"
  /** `validateCart` rejects star ids. */
  | "star-players";

export type PreMatchCommandResult =
  /** An empty list means the server already holds what the commit says. */
  | { kind: "commands"; commands: LiveCommand[] }
  | { kind: "unsupported"; step: PreMatchCommit["step"]; reason: UnsupportedReason };

const send = (...commands: LiveCommand[]): PreMatchCommandResult => ({ kind: "commands", commands });

export function preMatchCommandsOf(
  commit: PreMatchCommit,
  { viewerSide, live }: PreMatchCommandContext,
): PreMatchCommandResult {
  const unsupported = (reason: UnsupportedReason): PreMatchCommandResult => ({
    kind: "unsupported",
    step: commit.step,
    reason,
  });
  switch (commit.step) {
    case "players":
      return unsupported("no-server-state");
    case "expensiveMistake":
    case "fanRoll":
      return unsupported("server-rolls-at-begin");
    case "weatherRoll":
      return send({ type: "preMatchDie", side: commit.side, kind: "weather", die: commit.die });
    case "kickRoll":
      return send({ type: "preMatchDie", side: commit.side, kind: "kick", die: commit.die });
    case "kickTie":
      // The server clears both kick dice on a tie by itself.
      return send();
    case "kicking":
      return send({ type: "chooseKicker", side: viewerSide, kicking: commit.kicking });
    case "inducements": {
      const { side, items } = commit;
      if (inducementsConfirmed(live.inducements, side)) return send();
      if (items.some((item) => getStarPlayer(item.id))) return unsupported("star-players");
      const confirm: LiveCommand = { type: "confirmInducements", side };
      // Equal team values: the server rejects any purchase.
      if (live.inducementPlan && live.inducementPlan.higher === null) return send(confirm);
      return send({ type: "purchaseInducements", side, items }, confirm);
    }
    case "prayersRoll": {
      const recorded = live.prayerRolls?.[commit.side] ?? [];
      if (recorded.includes(commit.roll)) return send();
      return send({ type: "recordPrayerRolls", side: commit.side, rolls: [...recorded, commit.roll] });
    }
    default: {
      const unmapped: never = commit;
      return unmapped;
    }
  }
}

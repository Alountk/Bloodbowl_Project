import { postMatchFanFactor } from "@/lib/rules/fanFactor";
import { resolveInjury } from "@/lib/rules/injuries";
import { computeWinnings } from "@/lib/rules/winnings";
import type { ResultPayload } from "./api";
import type { ClosingReport, ClosingTeamReport } from "./actaClosure";

/**
 * Demo-only stand-in for the result route's automatic end-of-match rolls. It
 * uses the real rules with fixed dice, so the demo stays deterministic.
 */
const FAN_DIE = { home: 5, away: 2 } as const;
const PENDING_INJURY_ROLL = 10;

export function demoClosingReport(
  payload: ResultPayload,
  dedicatedFans: { home: number; away: number },
): ClosingReport {
  const attendance = {
    home: payload.home.ff ?? dedicatedFans.home + 2,
    away: payload.away.ff ?? dedicatedFans.away + 2,
  };
  const injuries = (["home", "away"] as const).flatMap((causing) =>
    payload[causing].casualties.map((victim, index) => ({
      team: victim.team,
      playerId: victim.rosterPlayerId,
      kind: resolveInjury(payload[causing].injuryRoll?.[index] ?? PENDING_INJURY_ROLL, 0).kind,
    })),
  );
  const sideOf = (side: "home" | "away"): ClosingTeamReport => {
    const rival = side === "home" ? "away" : "home";
    const own = payload[side].score;
    const other = payload[rival].score;
    return {
      winnings: computeWinnings({
        ffHome: attendance[side],
        ffAway: attendance[rival],
        ownTds: own,
        heldBall: payload[side].ballHeld,
      }),
      fanRoll: own === other ? null : FAN_DIE[side],
      fansBefore: dedicatedFans[side],
      fans: postMatchFanFactor({
        ff: dedicatedFans[side],
        result: own > other ? "win" : own < other ? "loss" : "draw",
        roll6: FAN_DIE[side],
      }),
      injuries: injuries
        .filter((injury) => injury.team === side)
        .map(({ playerId, kind }) => ({ playerId, kind })),
    };
  };
  return { home: sideOf("home"), away: sideOf("away") };
}

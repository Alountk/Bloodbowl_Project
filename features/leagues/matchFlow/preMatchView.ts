import { DEFAULT_COACHING, isCoachingStaff } from "@/features/teams/types";
import type { PreMatchState } from "@/lib/preMatchState";
import { inducementsConfirmed, type PersistedInducements } from "@/lib/rules/inducements";
import { emptyPreMatch, kickWinner, preMatchComplete, preMatchWeather } from "@/lib/rules/preMatch";
import { currentTeamValue, fieldedJourneymenOf, inducementsPending } from "@/lib/teamValue";

import { fanFactorOf, type FanFactorLine } from "../actaPreMatch";
import type { ActaPreMatchCaptureProps, PreMatchFinance } from "../actaPreMatchWizard";
import type { LiveMatchView, MatchTeamDetail } from "../api";

/**
 * Server state → the demo pre-match wizard, for version 2 matches
 * (match-flow-v2, S3). Pure: every
 * fact is read from the fixture GET, and what the server does not serve stays
 * empty. See `docs/match-flow-v2.md` for the gaps.
 */

type Side = "home" | "away";

/** Where the real match stands for one coach, in the server's own order. */
export type PreMatchStage =
  | "consent"
  | "players"
  | "fans"
  | "weather"
  | "inducements"
  | "prayers"
  | "kickToss"
  | "chooseKicker"
  | "ready"
  | "started";

/** The wizard step that captures each stage; null = outside the modal. */
export const WIZARD_STEP_OF = {
  consent: null,
  players: "players",
  fans: "fans",
  weather: "weather",
  inducements: "inducements",
  prayers: "prayers",
  kickToss: "kicking",
  chooseKicker: null,
  ready: null,
  started: null,
} as const satisfies Record<
  PreMatchStage,
  "players" | "fans" | "weather" | "inducements" | "prayers" | "kicking" | null
>;

/** The fixture GET serves each team's roster and coaching, which
 * `MatchTeamDetail` does not declare. */
type Team = MatchTeamDetail & { roster?: unknown; coaching?: unknown };

export interface PreMatchDetail {
  homeTeam: Team;
  awayTeam: Team;
  live: LiveMatchView | null;
}

export interface PreMatchView {
  stage: PreMatchStage;
  /** True when this coach cannot act until the rival does. */
  waiting: boolean;
  /** Kick-toss ties cleared so far. The wizard keeps its own copy of the kick
   * die and no prop resets it: remount it when this changes. */
  kickTies: number;
  /** Null before both coaches consent: the server accepts no pre-match command. */
  props: Omit<ActaPreMatchCaptureProps, "onCommit" | "dice"> | null;
}

const rivalOf = (side: Side): Side => (side === "home" ? "away" : "home");

/** The same current team value the server's inducement plan uses (p. 94). */
function valueOf(team: Team, live: LiveMatchView, side: Side): number {
  return currentTeamValue(
    {
      id: team.id,
      raceId: team.raceId,
      roster: team.roster,
      coaching: team.coaching,
      players: team.players.filter((player) => !player.journeyman),
    },
    { fielded: fieldedJourneymenOf(live.journeymen, side) },
  );
}

/**
 * Only the viewer's treasury is served (`inducementPlan.funds`). The rival's is
 * known only as the pot a higher-value rival confirmed; otherwise null.
 */
function treasuryOf(live: LiveMatchView, side: Side, viewerSide: Side): number | null {
  if (side !== viewerSide) {
    const pot = live.inducements?.budget?.[side];
    return live.inducementPlan?.higher === side ? (pot ?? null) : null;
  }
  if (live.viewerSide !== viewerSide) return 0;
  const funds = live.inducementPlan?.funds;
  if (funds?.kind === "mayor") return funds.potencial;
  return funds?.kind === "menor" ? funds.treasuryUsed : 0;
}

function financeOf(detail: PreMatchDetail, live: LiveMatchView, viewerSide: Side): PreMatchFinance {
  const sideOf = (side: Side) => {
    const team = side === "home" ? detail.homeTeam : detail.awayTeam;
    return { value: valueOf(team, live, side), treasury: treasuryOf(live, side, viewerSide), raceId: team.raceId };
  };
  return { home: sideOf("home"), away: sideOf("away") };
}

function stageOf(
  live: LiveMatchView,
  finance: PreMatchFinance,
  side: Side,
): Pick<PreMatchView, "stage" | "waiting"> {
  if (live.status === "pending") return { stage: "consent", waiting: false };
  if (live.status !== "ready") return { stage: "started", waiting: false };

  const preMatch: PreMatchState = live.preMatch ?? emptyPreMatch();
  const carts: PersistedInducements = live.inducements ?? { home: [], away: [] };
  const done = { home: inducementsConfirmed(carts, "home"), away: inducementsConfirmed(carts, "away") };
  const { home, away } = finance;
  const higher: Side | null = home.value === away.value ? null : home.value > away.value ? "home" : "away";
  const tossOpen = preMatch.kicking == null && preMatch.kickDice[side] == null;

  // Neither blocks `begin`, so a finished sequence never goes back to them.
  if (!preMatchComplete(preMatch)) {
    if (!preMatch.playersChecked?.[side]) return { stage: "players", waiting: false };
    if (preMatch.fanDice?.[side] == null) return { stage: "fans", waiting: false };
  }
  if (preMatch.weatherDice[side] == null) return { stage: "weather", waiting: false };
  // Equal values spend nothing, but the wizard still needs the confirmation.
  if (!done[side] && (higher !== null || tossOpen)) {
    return { stage: "inducements", waiting: higher !== null && higher !== side && !done[higher] };
  }
  const prayers = carts[side].find((item) => item.id === "prayers-to-nuffle")?.count ?? 0;
  if (tossOpen && (live.prayerRolls?.[side].length ?? 0) < prayers) return { stage: "prayers", waiting: false };
  if (preMatch.kicking == null) {
    // The server rejects kick dice while either side's inducements are open.
    if (tossOpen) return { stage: "kickToss", waiting: inducementsPending({ higher }, done) };
    const winner = kickWinner(preMatch);
    if (winner == null) return { stage: "kickToss", waiting: true };
    return { stage: "chooseKicker", waiting: winner !== side };
  }
  if (preMatchComplete(preMatch)) return { stage: "ready", waiting: false };
  return { stage: "weather", waiting: preMatch.weatherDice[rivalOf(side)] == null };
}

function dedicatedFansOf(coaching: unknown): number {
  return isCoachingStaff(coaching) ? coaching.dedicatedFans : DEFAULT_COACHING.dedicatedFans;
}

const availableOf = (team: Team): number =>
  team.players.filter((player) => player.alive && !player.missNextMatch && !player.journeyman).length;

/** The kickoff event once the match began; until then, the coach's own die. */
function fanLineOf(live: LiveMatchView, side: Side, base: number): FanFactorLine | null {
  const die = live.preMatch?.fanDice?.[side];
  return fanFactorOf(live.events, side) ?? (die == null ? null : { base, dice: die, total: base + die });
}

export function preMatchViewOf(detail: PreMatchDetail, viewerSide: Side): PreMatchView {
  const { live, homeTeam, awayTeam } = detail;
  if (live === null || live.status === "pending") {
    return { stage: "consent", waiting: false, kickTies: 0, props: null };
  }

  const finance = financeOf(detail, live, viewerSide);
  const preMatch: PreMatchState = live.preMatch ?? emptyPreMatch();
  const weather = preMatchWeather(preMatch);
  const { weatherDice } = preMatch;
  const carts = live.inducements;
  const homeBase = dedicatedFansOf(homeTeam.coaching);
  const awayBase = dedicatedFansOf(awayTeam.coaching);

  return {
    ...stageOf(live, finance, viewerSide),
    kickTies: preMatch.kickTies ?? 0,
    // `mistakes` is left out on purpose: the server rolls them at kickoff.
    props: {
      homeName: homeTeam.name,
      awayName: awayTeam.name,
      homeBase,
      awayBase,
      viewerSide,
      finance,
      lineup: { home: { available: availableOf(homeTeam) }, away: { available: availableOf(awayTeam) } },
      snapshot: {
        fans: { home: fanLineOf(live, "home", homeBase), away: fanLineOf(live, "away", awayBase) },
        playersChecked: preMatch.playersChecked ?? { home: false, away: false },
        weather:
          weather && weatherDice.home != null && weatherDice.away != null
            ? { roll: weatherDice.home + weatherDice.away, value: weather.kind }
            : null,
        weatherDice,
        inducements: { home: carts?.home ?? [], away: carts?.away ?? [] },
        inducementsDone: { home: inducementsConfirmed(carts, "home"), away: inducementsConfirmed(carts, "away") },
        kickDice: preMatch.kickDice,
        prayerRolls: live.prayerRolls ?? { home: [], away: [] },
        kicking: preMatch.kicking,
      },
    },
  };
}

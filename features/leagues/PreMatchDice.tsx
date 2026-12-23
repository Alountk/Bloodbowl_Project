"use client";

import { DieD6 } from "@/components/DieD6";
import { useI18n } from "@/lib/i18n";
import { rollD6 } from "@/lib/random";
import { kickWinner, preMatchWeather, type PersistedPreMatch } from "@/lib/rules/preMatch";

type Side = "home" | "away";

interface PreMatchCardProps {
  preMatch: PersistedPreMatch | null;
  names: { home: string; away: string };
  /** The caller's own side; null = watching only. */
  viewerSide: Side | null;
  onRoll: (die: number) => void;
  submitting: boolean;
}

const rivalOf = (side: Side): Side => (side === "home" ? "away" : "home");

/** Each side's die: the viewer rolls theirs once, the rival's is read-only. */
function Dice({
  dice,
  names,
  viewerSide,
  onRoll,
  submitting,
}: Omit<PreMatchCardProps, "preMatch"> & { dice: { home: number | null; away: number | null } }) {
  const { t } = useI18n();
  return (
    <div className="mt-2 flex flex-wrap justify-center gap-6">
      {(["home", "away"] as const).map((side) => {
        const canRoll = side === viewerSide && dice[side] == null && !submitting;
        return (
          <div key={side} className="flex flex-col items-center gap-1">
            <span className="text-xs font-semibold text-slate-600">{names[side]}</span>
            <DieD6
              value={dice[side]}
              size={48}
              label={t("match.preMatch.dieLabel", { team: names[side] })}
              rollLabel={t("match.preMatch.roll")}
              idleText={t(canRoll ? "match.preMatch.yourRoll" : "match.preMatch.pending")}
              resultText={(n) => t("match.preMatch.result", { n })}
              onRoll={canRoll ? () => onRoll(rollD6()) : undefined}
            />
          </div>
        );
      })}
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-border bg-panel px-4 py-4 text-center">
      <h3 className="text-xs font-bold uppercase tracking-wide text-navy">{title}</h3>
      {children}
    </section>
  );
}

/** The pre-match weather: each coach rolls 1D6 and the 2D6 sum sets it. */
export function PreMatchWeatherCard(props: PreMatchCardProps) {
  const { t } = useI18n();
  const { preMatch, names, viewerSide } = props;
  const dice = preMatch?.weatherDice ?? { home: null, away: null };
  const weather = preMatch ? preMatchWeather(preMatch) : null;
  const waitingFor =
    viewerSide != null && dice[viewerSide] != null && dice[rivalOf(viewerSide)] == null
      ? names[rivalOf(viewerSide)]
      : null;
  return (
    <Card title={t("match.preMatch.weatherTitle")}>
      <Dice {...props} dice={dice} />
      {weather ? (
        <p className="mt-2 text-sm font-semibold text-navy">
          {t("match.preMatch.weather", {
            weather: t(`match.weather.${weather.kind}`),
            roll: (dice.home ?? 0) + (dice.away ?? 0),
          })}
        </p>
      ) : waitingFor ? (
        <p className="mt-2 text-sm text-slate-600">{t("match.preMatch.waiting", { team: waitingFor })}</p>
      ) : null}
    </Card>
  );
}

/** The kick-off toss: higher die chooses whether to kick or receive. */
export function PreMatchKickCard({
  onChoose,
  ...props
}: PreMatchCardProps & { onChoose: (kicking: Side) => void }) {
  const { t } = useI18n();
  const { preMatch, names, viewerSide, submitting } = props;
  const dice = preMatch?.kickDice ?? { home: null, away: null };
  const winner = preMatch ? kickWinner(preMatch) : null;
  const kicking = preMatch?.kicking ?? null;
  // A tie clears both dice: the notice stays until the new toss has a die.
  const tied = kicking == null && preMatch?.kickTies != null && dice.home == null && dice.away == null;
  return (
    <Card title={t("match.preMatch.kickTitle")}>
      <Dice {...props} dice={dice} />
      {tied ? (
        <p role="status" aria-label={t("match.preMatch.tieLabel")} className="mt-2 text-sm font-semibold text-red">
          {t("match.preMatch.tie")}
        </p>
      ) : null}
      {kicking != null ? (
        <p className="mt-2 text-sm font-semibold text-navy">
          {t("match.preMatch.receives", { team: names[rivalOf(kicking)] })}
        </p>
      ) : winner != null && winner === viewerSide ? (
        <div className="mt-3 flex flex-wrap justify-center gap-3">
          {(["kick", "receive"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={submitting}
              onClick={() => onChoose(choice === "kick" ? winner : rivalOf(winner))}
              className="min-h-11 rounded-md bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-hover disabled:opacity-50"
            >
              {t(`match.preMatch.${choice}`)}
            </button>
          ))}
        </div>
      ) : winner != null ? (
        <p className="mt-2 text-sm text-slate-600">{t("match.preMatch.choosing", { team: names[winner] })}</p>
      ) : null}
    </Card>
  );
}

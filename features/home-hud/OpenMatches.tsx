"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { EmptyState, ErrorNotice, Skeleton } from "@/components/tactical/Feedback";
import { Badge } from "@/components/tactical/Badge";
import { buttonClass } from "@/components/tactical/Button";
import { Panel } from "@/components/tactical/Panel";
import { useI18n } from "@/lib/i18n";
import { formatMatchDate } from "@/features/leagues/MatchCard";
import type { PublicMatch } from "@/app/api/watch/today/route";

/** Today's matches of the leagues that opted in. Works with or without a session. */
export function OpenMatches() {
  const { t, locale } = useI18n();
  const [matches, setMatches] = useState<PublicMatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        const response = await fetch(`/api/watch/today?from=${encodeURIComponent(midnight.toISOString())}`);
        if (!response.ok) throw new Error(String(response.status));
        const payload = (await response.json()) as { matches: PublicMatch[] };
        if (cancelled) return;
        setMatches(payload.matches);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  return (
    <section aria-labelledby="hud-open" className="grid gap-3">
      <h2 id="hud-open" className="font-tac-display text-tac-headline font-bold uppercase">
        {t("hud.open.title")}
      </h2>
      {failed && <ErrorNotice message={t("hud.open.error")} retryLabel={t("hud.load.retry")} onRetry={reload} />}
      {!failed && !matches && <Skeleton label={t("hud.open.loading")} />}
      {!failed && matches?.length === 0 && <EmptyState title={t("hud.open.empty")} />}
      {!failed && matches && matches.length > 0 && (
        <Panel>
          <ul className="grid gap-4">
            {matches.map((match) => (
              <li key={match.fixtureId} className="grid items-center gap-2 sm:grid-cols-[1fr_auto]">
                <div>
                  <p className="text-tac-label font-semibold uppercase tracking-wider text-tac-muted">
                    {match.leagueName} · {t("hud.matches.round", { round: match.round })}
                  </p>
                  <p className="font-tac-display text-tac-title font-semibold uppercase">
                    <span>{match.home}</span>
                    <span className="mx-2 text-tac-cyan">
                      {match.live ? `${match.live.homeScore} – ${match.live.awayScore}` : "·"}
                    </span>
                    <span>{match.away}</span>
                  </p>
                  {match.live ? (
                    <Badge tone="live">{t("hud.matches.live")}</Badge>
                  ) : (
                    match.scheduledAt && (
                      <p className="text-sm text-tac-muted">{formatMatchDate(match.scheduledAt, locale)}</p>
                    )
                  )}
                </div>
                <Link href={`/watch/${match.watchToken}`} className={buttonClass("secondary", "sm")}>
                  {t("hud.action.live")}
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </section>
  );
}

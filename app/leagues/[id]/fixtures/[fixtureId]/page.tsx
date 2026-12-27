"use client";

import { use, useEffect, useState } from "react";
import { getMatchDetail } from "@/features/leagues/api";
import { MatchView } from "@/features/leagues/MatchView";
import { MatchViewV2 } from "@/features/leagues/MatchViewV2";
import { useI18n } from "@/lib/i18n";
import type { MatchFlowVersion } from "@/lib/matchFlow";
import { useUiFlag } from "@/lib/ui-flag";

interface MatchPageProps {
  params: Promise<{ id: string; fixtureId: string }>;
}

/**
 * The fixture route. A thin client page exactly like `/leagues` and
 * `/teams/create`: the auth gate and session come from the root layout, so
 * this page just picks the surface.
 *
 * ui-refresh (UIR-1 / UIR-2): SIXTH declared seam — `useUiFlag()` picks
 * EXACTLY one surface, never both. Both surfaces receive the identical
 * `{leagueId, fixtureId}` contract (the route passes both), and a bare
 * `useUiFlag()` without a provider falls back to `false` (legacy).
 *
 * The branch lives HERE, not inside `MatchView.tsx`: that ~1900-line surface
 * and its shared subcomponents stay flag-free (VERIFY-ONLY), and the spectator
 * route (`/watch/[token]`, `WatchMatchView`) must stay flag-free (UIR-2).
 *
 * A version 2 match shows the new surface to every coach, whatever their
 * browser preference says (docs/match-flow-v2.md).
 */
export default function MatchPage({ params }: MatchPageProps) {
  const { id, fixtureId } = use(params);
  const uiV2 = useUiFlag();
  const { version: flowVersion, failed, retry } = useFlowVersion(id, fixtureId, !uiV2);
  const { t } = useI18n();

  if (!uiV2 && failed) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-4">
        <p className="text-sm font-semibold text-red">{t("match.flow.loadFailed")}</p>
        <button
          type="button"
          onClick={retry}
          className="min-h-10 border border-navy px-4 py-2 text-sm font-semibold text-navy"
        >
          {t("common.retry")}
        </button>
      </div>
    );
  }
  if (!uiV2 && flowVersion === null) {
    return (
      <p role="status" className="p-4 text-sm font-semibold text-navy">
        {t("common.loading")}
      </p>
    );
  }
  return uiV2 || flowVersion === 2 ? (
    <MatchViewV2 leagueId={id} fixtureId={fixtureId} />
  ) : (
    <MatchView leagueId={id} fixtureId={fixtureId} />
  );
}

/**
 * `version` is `null` while reading. A 4xx falls to version 1, whose screen
 * explains it. Any other failure is retried by hand: guessing could leave the
 * two coaches on different screens.
 */
function useFlowVersion(leagueId: string, fixtureId: string, needed: boolean) {
  const [version, setVersion] = useState<MatchFlowVersion | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    getMatchDetail(leagueId, fixtureId)
      .then((detail) => {
        if (!cancelled) setVersion(detail.flowVersion ?? 1);
      })
      .catch((error: { status?: number }) => {
        if (cancelled) return;
        const status = error.status ?? 0;
        if (status >= 400 && status < 500) setVersion(1);
        else setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [leagueId, fixtureId, needed, attempt]);
  const retry = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  return { version, failed, retry };
}

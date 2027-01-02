"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/tactical/Button";
import { Dialog, EmptyState, ErrorNotice, Skeleton } from "@/components/tactical/Feedback";
import { TextField } from "@/components/tactical/FormControls";
import { MatchCard } from "@/components/tactical/MatchCard";
import { Panel } from "@/components/tactical/Panel";
import { StandingsGrid, type StandingsLabels } from "@/components/tactical/StandingsGrid";
import { StatTile } from "@/components/tactical/StatTile";
import { useI18n } from "@/lib/i18n";
import { acceptFixtureProposal, proposeFixtureDate } from "@/features/leagues/api";
import { formatMatchDate } from "@/features/leagues/MatchCard";
import { formatRulebookCost } from "@/features/teams/format";
import type { HomeLeague, HomeMatch, HomePayload } from "@/app/api/me/home/route";
import { HudShell } from "./HudShell";
import { RELEASE_NOTES } from "./releaseNotes";

const COLUMNS = ["pos", "team", "played", "won", "drawn", "lost", "points", "tdFor", "tdAgainst", "tdDiff"] as const;

const HEADING = "font-tac-display text-tac-headline font-bold uppercase";

/** The redesigned home screen for a signed-in coach. */
export function HomeHud() {
  const { t, locale } = useI18n();
  const [data, setData] = useState<HomePayload | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const [leagueIndex, setLeagueIndex] = useState<number | null>(null);
  const [dating, setDating] = useState<HomeMatch | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/me/home");
        if (!response.ok) throw new Error(String(response.status));
        const payload = (await response.json()) as HomePayload;
        if (cancelled) return;
        setData(payload);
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

  /** Runs a date action, then reloads so the card shows the new state either way. */
  const act = async (action: () => Promise<unknown>) => {
    // A second tap while the first is in flight would be rejected and read as a failure.
    if (sending.current) return;
    sending.current = true;
    setActionFailed(false);
    try {
      await action();
    } catch {
      setActionFailed(true);
    }
    sending.current = false;
    reload();
  };

  const first = data ? Math.max(0, data.leagues.findIndex((league) => league.id === data.matches[0]?.leagueId)) : 0;
  const league = data?.leagues[leagueIndex ?? first];

  return (
    <HudShell active="/">
      <div className="grid gap-8">
        {failed && <ErrorNotice message={t("hud.load.error")} retryLabel={t("hud.load.retry")} onRetry={reload} />}
        {!failed && !data && <Skeleton label={t("hud.load.loading")} />}

        {data && (
          <section aria-labelledby="hud-matches" className="grid gap-4">
            <h1 id="hud-matches" className={HEADING}>
              {t("hud.matches.title")}
            </h1>
            {actionFailed && <ErrorNotice message={t("hud.date.error")} />}
            {data.matches.length === 0 ? (
              <EmptyState title={t("hud.matches.empty")} />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {data.matches.map((match) => (
                  <HomeMatchCard
                    key={match.fixtureId}
                    match={match}
                    onDate={() => setDating(match)}
                    onConfirm={() =>
                      void act(() => acceptFixtureProposal(match.leagueId, match.fixtureId, match.proposalId!))
                    }
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {data && league && (
          <LeagueSection
            league={league}
            index={leagueIndex ?? first}
            total={data.leagues.length}
            onSelect={setLeagueIndex}
          />
        )}

        <section aria-labelledby="hud-news" className="grid gap-3">
          <h2 id="hud-news" className={HEADING}>
            {t("hud.news.title")}
          </h2>
          <Panel>
            <ul className="grid gap-3">
              {RELEASE_NOTES.map((note) => (
                <li key={note.date} className="text-sm">
                  <time dateTime={note.date} className="mr-3 text-tac-label font-semibold text-tac-cyan">
                    {note.date}
                  </time>
                  {note.text[locale]}
                </li>
              ))}
            </ul>
          </Panel>
        </section>
      </div>

      <DateDialog
        match={dating}
        onClose={() => setDating(null)}
        onSend={(match, date) => {
          setDating(null);
          void act(() => proposeFixtureDate(match.leagueId, match.fixtureId, date));
        }}
      />
    </HudShell>
  );
}

function HomeMatchCard({
  match,
  onDate,
  onConfirm,
}: {
  match: HomeMatch;
  onDate: () => void;
  onConfirm: () => void;
}) {
  const { t, locale } = useI18n();
  const coach = (name: string | null) => name ?? t("hud.matches.noCoach");
  const linked = match.state === "teams" || match.state === "live" || match.state === "report";

  return (
    <MatchCard
      league={match.leagueName}
      round={t("hud.matches.round", { round: match.round })}
      home={{ team: match.home.team, coach: coach(match.home.coach) }}
      away={{ team: match.away.team, coach: coach(match.away.coach) }}
      state={match.state}
      detail={match.date && match.state !== "report" ? formatMatchDate(match.date, locale) : undefined}
      liveLabel={t("hud.matches.live")}
      actionLabel={t(`hud.action.${match.state}`)}
      href={linked ? `/leagues/${match.leagueId}/fixtures/${match.fixtureId}` : undefined}
      onAction={match.state === "confirm" ? onConfirm : onDate}
      secondaryLabel={match.state === "confirm" ? t("hud.action.another") : undefined}
      onSecondary={onDate}
    />
  );
}

function DateDialog({
  match,
  onClose,
  onSend,
}: {
  match: HomeMatch | null;
  onClose: () => void;
  onSend: (match: HomeMatch, isoDate: string) => void;
}) {
  const { t } = useI18n();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("date") ?? "");
    if (match && value) onSend(match, new Date(value).toISOString());
  };

  return (
    <Dialog
      open={match !== null}
      title={match ? `${match.home.team} · ${match.away.team}` : ""}
      closeLabel={t("hud.close")}
      onClose={onClose}
    >
      <form onSubmit={submit} className="grid gap-4">
        <TextField name="date" type="datetime-local" label={t("hud.date.label")} required />
        <Button type="submit">{t("hud.date.send")}</Button>
      </form>
    </Dialog>
  );
}

function LeagueSection({
  league,
  index,
  total,
  onSelect,
}: {
  league: HomeLeague;
  index: number;
  total: number;
  onSelect: (index: number) => void;
}) {
  const { t } = useI18n();
  const labels = {
    caption: t("hud.standings.caption"),
    ...Object.fromEntries(COLUMNS.map((column) => [column, t(`hud.col.${column}`)])),
  } as StandingsLabels;
  const money = (value: number | null) => (value === null ? "—" : formatRulebookCost(value));
  const team = league.team;

  return (
    <section aria-labelledby="hud-league" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="hud-league" className={HEADING}>
          {t("hud.league.title")}
        </h2>
        {total > 1 && (
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              aria-label={t("hud.league.previous")}
              onClick={() => onSelect((index - 1 + total) % total)}
            >
              ‹
            </Button>
            <span aria-live="polite" className="text-sm font-semibold">
              {t("hud.league.position", { index: index + 1, total })}
            </span>
            <Button
              variant="secondary"
              size="sm"
              aria-label={t("hud.league.next")}
              onClick={() => onSelect((index + 1) % total)}
            >
              ›
            </Button>
          </div>
        )}
      </div>
      <p className="font-tac-display text-tac-title font-semibold uppercase text-tac-cyan">
        {league.name}
        {team && <span className="text-tac-muted"> · {team.name}</span>}
      </p>

      {league.standings.length === 0 ? (
        <EmptyState title={t("hud.standings.empty")} />
      ) : (
        <StandingsGrid rows={league.standings} labels={labels} highlightTeamId={team?.id} />
      )}

      {team && (
        <div className="grid gap-4 md:grid-cols-2">
          <Panel aria-label={t("hud.ready.title")}>
            <h3 className="mb-3 text-tac-label font-semibold uppercase tracking-wider text-tac-muted">
              {t("hud.ready.title")}
            </h3>
            {team.ready.length === 0 ? (
              <p className="text-sm text-tac-muted">{t("hud.ready.empty")}</p>
            ) : (
              <ul className="grid gap-2">
                {team.ready.map((player) => (
                  <li key={player.id} className="flex justify-between gap-3 text-sm">
                    <span>{player.name}</span>
                    <span className="font-semibold text-tac-gold">{t("hud.ready.pe", { pe: player.pe })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <div className="grid grid-cols-3 content-start gap-3">
            <StatTile label={t("hud.team.value")} value={money(team.value)} tone="cyan" />
            <StatTile label={t("hud.team.treasury")} value={money(team.treasury)} tone="gold" />
            <StatTile label={t("hud.team.casualties")} value={team.casualties} tone="alert" />
          </div>
        </div>
      )}
    </section>
  );
}

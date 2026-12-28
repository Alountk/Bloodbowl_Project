"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";

import { ActaPreMatchReport, ActaPreMatchWizard, ActaReceiverPicker, type PreMatchCommit } from "../actaPreMatchWizard";
import type { LiveCommand, MatchDetail } from "../api";
import { preMatchCommandsOf } from "./preMatchCommands";
import { preMatchViewOf, WIZARD_STEP_OF } from "./preMatchView";

/** The live route answers a lost write race with either wording. */
const isSeqConflict = (error: unknown): boolean =>
  (error as { status?: number }).status === 409 &&
  /^seq(uence)? conflict$/i.test((error as Error).message);

/**
 * The guided pre-match of one coach in a version 2 match (match-flow-v2, S4):
 * the demo wizard over the fixture GET, its commits sent to the live route one
 * command at a time, with a refetch after each.
 */
export function PreMatchGuide({
  detail,
  viewerSide,
  send,
  refresh,
  onError,
}: {
  detail: MatchDetail;
  viewerSide: "home" | "away";
  send: (command: LiveCommand) => Promise<unknown>;
  refresh: () => Promise<MatchDetail | null>;
  onError: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [failures, setFailures] = useState(0);
  const latest = useRef(detail);
  useEffect(() => {
    latest.current = detail;
  }, [detail]);
  const queue = useRef(Promise.resolve());
  /** Bumped on failure: commits queued behind a failed one are dropped. */
  const generation = useRef(0);

  const view = preMatchViewOf(detail, viewerSide);
  if (detail.live?.status !== "ready" || view.props === null) return null;

  const reload = async () => {
    const next = await refresh();
    if (next === null) throw new Error(t("match.loadError"));
    // A slower, older answer must not replace a newer state.
    if ((next.live?.seq ?? 0) >= (latest.current.live?.seq ?? 0)) latest.current = next;
  };

  /** Sends what the commit still needs, judged from the latest fixture read. */
  const attempt = async (commit: PreMatchCommit) => {
    const { live } = latest.current;
    if (live === null) return;
    const result = preMatchCommandsOf(commit, { viewerSide, live });
    if (result.kind === "unsupported") throw new Error(t("match.executeError"));
    for (const command of result.commands) {
      await send(command);
      await reload();
    }
  };

  const run = async (commit: PreMatchCommit) => {
    try {
      await attempt(commit);
    } catch (error) {
      if (!isSeqConflict(error)) throw error;
      // Retry once from the refetched state: another tab may have stored it.
      await reload();
      await attempt(commit);
    }
  };

  const commit = (value: PreMatchCommit) => {
    const queued = generation.current;
    onError(null);
    queue.current = queue.current.then(async () => {
      if (queued !== generation.current) return;
      try {
        await run(value);
      } catch (error) {
        // Close so the error shows, and remount so the wizard forgets what
        // the server did not take.
        generation.current += 1;
        setFailures((count) => count + 1);
        setOpen(false);
        onError(error instanceof Error ? error.message : t("match.executeError"));
        await refresh();
      }
    });
  };

  const { props, stage, waiting, kickTies } = view;
  const rival = viewerSide === "home" ? props.awayName : props.homeName;
  return (
    <div className="border-t border-red bg-background px-4 py-4">
      {kickTies > 0 && stage === "kickToss" && props.snapshot.kickDice[viewerSide] === null ? (
        <p role="status" className="mb-2 text-sm font-semibold text-red">
          {t("match.preMatch.tie")}
        </p>
      ) : null}
      {waiting ? (
        <p role="status" className="text-sm font-semibold text-navy">
          {t("match.preMatch.waitingRival", { team: rival })}
        </p>
      ) : stage === "chooseKicker" ? (
        <ActaReceiverPicker homeName={props.homeName} awayName={props.awayName} onCommit={commit} />
      ) : WIZARD_STEP_OF[stage] !== null ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-md bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-hover"
        >
          {t("pre.complete")}
        </button>
      ) : null}
      <ActaPreMatchReport homeName={props.homeName} awayName={props.awayName} snapshot={props.snapshot} />
      <ActaPreMatchWizard
        // The wizard keeps its own dice and cart: remount it on a kick tie or
        // a rejected command.
        key={`${kickTies}:${failures}`}
        {...props}
        serverRules
        onCommit={commit}
        open={open}
        onDismiss={() => setOpen(false)}
        onFinish={() => setOpen(false)}
      />
    </div>
  );
}

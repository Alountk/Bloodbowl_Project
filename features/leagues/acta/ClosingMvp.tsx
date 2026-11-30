"use client";

import { useState } from "react";
import type { RosterPlayerRef } from "../MatchResolveModal";
import type { MvpDraw } from "../api";

const NOMINEES = 6;

export interface ClosingMvpProps {
  side: "home" | "away";
  teamName: string;
  /** The players who may be nominated: available roster and journeymen. */
  roster: RosterPlayerRef[];
  draw: MvpDraw | null;
  /** The six sent to the draw, in die order; shown read-only afterwards. */
  nominees: string[] | null;
  /** The picks so far, held by the caller so leaving the dialog keeps them. */
  picked: string[];
  onPickedChange: (players: string[]) => void;
  onDraw: (players: string[]) => Promise<void>;
}

/**
 * One team's part of the closing phase: nominate six players, numbered in pick
 * order, and let the server roll 1D6 for the MVP. A drawn side is read-only.
 */
export function ClosingMvp({
  side,
  teamName,
  roster,
  draw,
  nominees,
  picked,
  onPickedChange,
  onDraw,
}: ClosingMvpProps) {
  const [drawing, setDrawing] = useState(false);
  const [failed, setFailed] = useState(false);
  const nameOf = (id: string) => roster.find((player) => player.id === id)?.name ?? id;

  const toggle = (id: string) => {
    if (picked.includes(id)) onPickedChange(picked.filter((other) => other !== id));
    else if (picked.length < NOMINEES) onPickedChange([...picked, id]);
  };

  const submit = async () => {
    setFailed(false);
    setDrawing(true);
    try {
      await onDraw(picked);
    } catch {
      setFailed(true);
    } finally {
      setDrawing(false);
    }
  };

  return (
    <div data-testid={`closing-mvp-${side}`} className="border border-border bg-panel p-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.06em] text-slate">{teamName}</p>
      {draw ? (
        <>
          <p role="status" className="mt-1 text-sm text-ink">
            MVP: <b className="text-navy">{nameOf(draw.playerId)}</b>{" "}
            <span className="text-slate">· 1D6: {draw.roll}</span>
          </p>
          {nominees ? (
            <ol className="mt-2 grid gap-1 sm:grid-cols-2">
              {nominees.map((id, index) => (
                <li
                  key={id}
                  className={`border px-2 py-1.5 text-sm text-ink ${
                    id === draw.playerId ? "border-navy bg-background font-bold" : "border-border"
                  }`}
                >
                  {`${index + 1} · ${nameOf(id)}${id === draw.playerId ? " — MVP" : ""}`}
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : (
        <>
          <p className="mt-1 text-xs text-slate-600">
            Elige 6 jugadores que hayan jugado. El orden es su número en el 1D6 y el sorteo es
            definitivo.
          </p>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {roster.map((player) => {
              const number = picked.indexOf(player.id) + 1;
              const label = number ? `${number} · ${player.name}` : player.name;
              return (
                <li key={player.id}>
                  <label
                    className={`flex min-h-11 items-center gap-2 border px-2 py-1.5 text-sm text-ink ${
                      number ? "border-navy bg-background" : "border-border"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={number > 0}
                      disabled={drawing || (!number && picked.length === NOMINEES)}
                      onChange={() => toggle(player.id)}
                      aria-label={label}
                      className="accent-navy"
                    />
                    <span className="truncate">{label}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {failed ? (
            <p role="alert" className="mt-2 text-sm font-semibold text-red">
              No se pudo sortear el MVP. Revisa la selección e inténtalo de nuevo.
            </p>
          ) : null}
          <div className="mt-2 flex items-center justify-between gap-3">
            <p aria-live="polite" className="text-xs font-bold text-navy">
              {picked.length}/{NOMINEES}
            </p>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={drawing || picked.length !== NOMINEES}
              className="min-h-11 rounded-sm bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              Sortear MVP
            </button>
          </div>
        </>
      )}
    </div>
  );
}

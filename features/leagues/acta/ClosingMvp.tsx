"use client";

import { useState } from "react";
import { PE_MVP } from "@/lib/rules";
import type { RosterPlayerRef } from "../MatchResolveModal";
import type { MvpDraw } from "../api";

const NOMINEES = 6;

export interface ClosingMvpProps {
  side: "home" | "away";
  teamName: string;
  /** The players who may be nominated: available roster and journeymen. */
  roster: RosterPlayerRef[];
  draw: MvpDraw | null;
  /** "own" picks at once, "absent" picks behind the admin override, "none"
   * only reports the status. */
  access: "own" | "absent" | "none";
  onDraw: (players: string[]) => Promise<void>;
}

/**
 * One team's closing phase: nominate six players, numbered in pick order, and
 * let the server roll 1D6 for the MVP. A stored draw is final.
 */
export function ClosingMvp({ side, teamName, roster, draw, access, onDraw }: ClosingMvpProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const [overriding, setOverriding] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [failed, setFailed] = useState(false);
  const picking = !draw && (access === "own" || (access === "absent" && overriding));

  const toggle = (id: string) =>
    setPicked((prev) =>
      prev.includes(id)
        ? prev.filter((other) => other !== id)
        : prev.length < NOMINEES
          ? [...prev, id]
          : prev,
    );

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
    <div data-testid={`closing-mvp-${side}`} className="border border-border p-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.06em] text-slate">{teamName}</p>
      {draw ? (
        <p role="status" className="mt-1 text-sm text-ink">
          MVP:{" "}
          <b className="text-navy">
            {roster.find((player) => player.id === draw.playerId)?.name ?? draw.playerId}
          </b>{" "}
          <span className="text-slate">
            · 1D6: {draw.roll} · ★{PE_MVP} PE
          </span>
        </p>
      ) : picking ? (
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
      ) : (
        <>
          <p role="status" className="mt-1 text-sm text-slate">
            Pendiente de que su entrenador elija los 6.
          </p>
          {access === "absent" ? (
            <button
              type="button"
              onClick={() => setOverriding(true)}
              className="mt-2 min-h-11 rounded-sm border border-navy px-3 py-1.5 text-xs font-semibold text-navy hover:bg-background"
            >
              Elegir por el entrenador ausente
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

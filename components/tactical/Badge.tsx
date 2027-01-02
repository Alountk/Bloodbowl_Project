import type { ReactNode } from "react";

export type BadgeTone = "open" | "playing" | "finished" | "live";

const TONES: Record<BadgeTone, string> = {
  open: "border-tac-cyan/50 bg-tac-cyan/10 text-tac-cyan",
  playing: "border-tac-gold/50 bg-tac-gold/10 text-tac-gold",
  finished: "border-tac-line bg-tac-raised text-tac-muted",
  live: "border-tac-crimson bg-tac-crimson/20 text-tac-rose",
};

export function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-2 border px-2 py-1 text-tac-label font-semibold uppercase tracking-wider ${TONES[tone]}`}
    >
      <span aria-hidden="true" className="size-2 bg-current" />
      {children}
    </span>
  );
}

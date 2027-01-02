import Link from "next/link";
import { Badge } from "./Badge";
import { Button, buttonClass, type ButtonVariant } from "./Button";
import { Panel } from "./Panel";

export type MatchCardState = "pickDate" | "confirm" | "waiting" | "teams" | "live" | "report";

const ACTION: Record<MatchCardState, ButtonVariant> = {
  pickDate: "primary",
  confirm: "primary",
  waiting: "ghost",
  teams: "secondary",
  live: "danger",
  report: "secondary",
};

interface Side {
  team: string;
  coach: string;
}

export interface MatchCardProps {
  league: string;
  round: string;
  home: Side;
  away: Side;
  state: MatchCardState;
  /** Proposed or agreed date, already formatted. */
  detail?: string;
  actionLabel: string;
  /** A destination renders the action as a link. */
  href?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  liveLabel?: string;
}

function SideName({ side, align }: { side: Side; align: "text-left" | "text-right" }) {
  return (
    <div className={`min-w-0 ${align}`}>
      <p className="font-tac-display text-tac-title font-bold uppercase break-words">{side.team}</p>
      <p className="truncate text-xs text-tac-muted">{side.coach}</p>
    </div>
  );
}

export function MatchCard({
  league,
  round,
  home,
  away,
  state,
  detail,
  actionLabel,
  href,
  onAction,
  secondaryLabel,
  onSecondary,
  liveLabel,
}: MatchCardProps) {
  const variant = ACTION[state];
  return (
    <Panel tone={state === "live" ? "alert" : "default"} className="flex flex-col gap-3 font-tac-body">
      <header className="flex flex-wrap items-center justify-between gap-2 text-tac-label font-semibold uppercase tracking-wider">
        <span className="text-tac-cyan">{league}</span>
        <span className="flex items-center gap-2 text-tac-muted">
          {state === "live" && liveLabel && <Badge tone="live">{liveLabel}</Badge>}
          {round}
        </span>
      </header>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-t border-tac-line pt-3">
        <SideName side={home} align="text-left" />
        <span aria-hidden="true" className="font-tac-display font-bold text-tac-faint">
          VS
        </span>
        <SideName side={away} align="text-right" />
      </div>
      {detail && (
        <p className={`text-sm font-semibold ${state === "teams" ? "text-tac-cyan-soft" : "text-tac-gold"}`}>{detail}</p>
      )}
      <div className="mt-auto grid gap-2">
        {href ? (
          <Link href={href} className={buttonClass(variant)}>
            {actionLabel}
          </Link>
        ) : (
          <Button variant={variant} disabled={state === "waiting"} onClick={onAction}>
            {actionLabel}
          </Button>
        )}
        {secondaryLabel && (
          <Button variant="ghost" size="sm" onClick={onSecondary}>
            {secondaryLabel}
          </Button>
        )}
      </div>
    </Panel>
  );
}

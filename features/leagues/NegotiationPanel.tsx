import { useI18n } from "@/lib/i18n";
import type { FixtureDraft, ScheduleProposal } from "./api";

/** Pure: builds a UTC ISO timestamp from a YYYY-MM-DD date and HH:MM time. */
export function buildProposalDateTime(date: string, time: string): string | null {
  if (!date || !time) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (!y || !m || !d || Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return new Date(y, m - 1, d, hh, mm, 0, 0).toISOString();
}

export interface NegotiationPanelProps {
  fixture: FixtureDraft;
  /** Maps a member team id → team display name. */
  teamNameById: Map<string, string>;
  /** Session user id, used to detect self vs other participant proposals. */
  currentUserId: string;
  /** True when the viewer owns the fixture's home or away team. */
  isParticipant: boolean;
  /** True when the viewer owns the league (admin). Retained for the caller's
   * role contract; the participant rule alone decides the controls. */
  isLeagueOwner: boolean;
  /** Fires with an ISO timestamp to POST propose. */
  onPropose: (date: string) => void;
  /** Fires with a proposal id to POST accept. */
  onAccept: (proposalId: string) => void;
  onClose: () => void;
  /** A failed propose/accept message to surface near the history (keeps the panel open). */
  submitError?: string | null;
}

/** Finds the single active (open, unaccepted) proposal, if any. */
function latestActiveProposal(proposals: ScheduleProposal[]): ScheduleProposal | null {
  // The API returns proposals orderBy createdAt desc → newest first.
  return (
    proposals.find((p) => p.acceptedAt === null && p.closedAt === null) ?? null
  );
}

/**
 * Negotiation panel (modal) for agreeing a match date. Only the two match
 * participants get the propose/accept controls (a league owner who owns one of
 * the fixture's teams counts as a participant); non-participants, including a
 * league owner who does NOT play the fixture, see the history read-only with no
 * controls. History shows the author, the proposed date/time and — on an
 * accepted proposal — "✓ Acordado".
 */
export function NegotiationPanel({
  fixture,
  teamNameById,
  currentUserId,
  isParticipant,
  onPropose,
  onAccept,
  onClose,
  submitError,
}: NegotiationPanelProps) {
  const { t } = useI18n();
  const canNegotiate = isParticipant;
  // Re-negotiation (rejornar) stays open for a scheduled-but-not-played fixture;
  // only a pending OR scheduled participant may propose/accept before play.
  const negotiationOpen =
    canNegotiate &&
    (fixture.status === "pending" || fixture.status === "scheduled");
  const active = latestActiveProposal(fixture.proposals);
  const otherActive = active && active.userId !== currentUserId ? active : null;
  const homeName = teamNameById.get(fixture.homeTeamId) ?? t("match.teamFallback");
  const awayName = teamNameById.get(fixture.awayTeamId) ?? t("match.teamFallback");
  // Resolve proposer display names from the two participants (home/away owners).
  const ownerNameByUserId = new Map<string, string>();
  for (const owner of [fixture.homeOwner, fixture.awayOwner]) {
    if (owner) ownerNameByUserId.set(owner.id, owner.name ?? owner.id);
  }
  // The rival of a proposal author is the OTHER participant — used for the
  // "✓ validated by the rival" marker on the proposer's own accepted proposal.
  const opponentOf = (userId: string): string | undefined => {
    const owners = [fixture.homeOwner, fixture.awayOwner].filter(
      (o): o is NonNullable<typeof o> => o != null && o.id !== userId,
    );
    const name = owners[0] ? ownerNameByUserId.get(owners[0].id) : undefined;
    return name ?? undefined;
  };
  const title = t("negotiation.title", { home: homeName, away: awayName });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md border border-border bg-panel shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between bg-navy px-4 py-3 text-white">
          <h3 className="text-sm font-bold">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("negotiation.closeAria")}
            className="text-xs font-semibold text-white/80 hover:text-white"
          >
            ✕ {t("common.close")}
          </button>
        </header>

        <div className="px-4 py-3">
          <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            {t("negotiation.history")}
          </h4>
          {submitError ? (
            <p role="alert" className="mb-2 text-xs text-red-600">
              {submitError}
            </p>
          ) : null}
          <ul className="divide-y divide-fill-hover">
            {fixture.proposals.length === 0 ? (
              <li className="py-2 text-sm text-slate-500">
                {t("negotiation.noProposals")}
              </li>
            ) : (
              fixture.proposals.map((proposal) => (
                <li
                  key={proposal.id}
                  className={`flex flex-wrap items-center justify-between gap-2 py-2 text-sm ${
                    proposal.acceptedAt ? "bg-green-50 px-2" : ""
                  }`}
                >
                  <span className="min-w-[70px] font-bold text-navy">
                    {ownerNameByUserId.get(proposal.userId) ?? proposal.userId}
                  </span>
                  <span className="text-slate-strong">
                    {formatProposalDateTime(proposal.date)} · {authorDisplay(proposal, t)}
                  </span>
                  {proposal.acceptedAt ? (
                    proposal.userId === currentUserId ? (
                      // The proposer sees the rival's confirmation as the
                      // "validated by opponent" check they asked for.
                      <span className="font-bold text-green-600">
                        {t("negotiation.validatedBy", {
                          name: opponentOf(proposal.userId) ?? "",
                        })}
                      </span>
                    ) : (
                      <span className="font-bold text-green-600">{t("negotiation.accepted")}</span>
                    )
                  ) : otherActive?.id === proposal.id && negotiationOpen ? (
                    <button
                      type="button"
                      onClick={() => onAccept(proposal.id)}
                      className="rounded-sm bg-navy px-2.5 py-1 text-xs font-semibold text-white hover:bg-navy-hover"
                    >
                      {t("negotiation.accept")}
                    </button>
                  ) : active?.id === proposal.id && negotiationOpen ? (
                    // The viewer's OWN pending proposal: shown immediately as a
                    // card in "waiting for the rival" state (edge-case fix).
                    <span className="font-bold text-slate-500">{t("negotiation.waiting")}</span>
                  ) : null}
                </li>
              ))
            )}
          </ul>

          {fixture.status === "scheduled" && canNegotiate ? (
            <p className="mt-3 text-xs font-bold uppercase tracking-wide text-navy">
              {t("negotiation.reschedule")}
            </p>
          ) : null}

          {negotiationOpen ? (
            <ProposeForm onPropose={onPropose} />
          ) : canNegotiate ? (
            <p className="mt-3 text-xs text-slate-500">
              {t("negotiation.closed")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function authorDisplay(proposal: ScheduleProposal, t: (key: string, params?: Record<string, string | number>) => string): string {
  return proposal.acceptedAt ? t("negotiation.authorAccepts") : t("negotiation.authorProposes");
}

/** Pure: formats a proposal ISO date for the history list with its time. */
export function formatProposalDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ProposeForm({ onPropose }: { onPropose: (date: string) => void }) {
  const { t } = useI18n();
  return (
    <form
      className="mt-3 border-t border-border pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const iso = buildProposalDateTime(
          String(form.get("date") ?? ""),
          String(form.get("time") ?? ""),
        );
        if (iso) onPropose(iso);
      }}
    >
      <div className="flex flex-wrap gap-2">
        <label className="min-w-36 flex-1 text-xs font-medium text-slate-600">
          {t("negotiation.date")}
          <input
            name="date"
            type="date"
            required
            aria-label={t("negotiation.proposedDate")}
            className="mt-1 w-full rounded-sm border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
        <label className="min-w-36 flex-1 text-xs font-medium text-slate-600">
          {t("negotiation.time")}
          <input
            name="time"
            type="time"
            required
            aria-label={t("negotiation.proposedTime")}
            className="mt-1 w-full rounded-sm border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
        <button
          type="submit"
          className="self-end rounded-sm bg-navy px-4 py-1.5 text-sm font-bold text-white hover:bg-navy-hover"
        >
          {t("negotiation.propose")}
        </button>
      </div>
    </form>
  );
}

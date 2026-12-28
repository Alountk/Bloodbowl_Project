"use client";

import { useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";

/**
 * RAU-43: the shared explanatory modal for INCOMING two-phase events — the
 * rival's concede proposal, or a casualty proposal the rival inflicted. A
 * centered white card over a semi-transparent backdrop (`fixed inset-0 z-50`,
 * above the sticky z-40 header) keeps the match visible behind it. Dismissible
 * ONLY via the action buttons — there is deliberately no backdrop/close click
 * (the two-phase contract: the responder decides, never the backdrop).
 */
function IncomingEventModal({
  ariaLabel,
  title,
  body,
  actions,
}: {
  ariaLabel: string;
  title: string;
  body: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md border border-border bg-panel shadow-xl">
        <header className="flex items-center justify-between bg-navy px-4 py-3 text-white">
          <h3 className="text-sm font-bold">{title}</h3>
        </header>
        <div className="px-4 py-3">
          {body}
          <div className="mt-4 flex justify-end gap-2">{actions}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * RAU-38 concession controls in the turn zone (visible to BOTH coaches while
 * live): the "Conceder" outline-red button expands to an inline confirm
 * ("¿Conceder el partido?" → "Sí, conceder" / "Cancelar") before firing the
 * proposal. Once a proposal is pending the PROPOSER sees "Esperando respuesta
 * del rival…" inline, and the rival sees an EXPLANATORY MODAL ("El rival se
 * rinde") with "Aceptar" / "Rechazar" (RAU-43). The server stays authoritative
 * — the POST route enforces live + side + responder roles (a bypass returns
 * 409).
 */
export function ConcedeControls({
  viewerSide,
  proposedBy,
  submitting,
  onPropose,
  onRespond,
}: {
  viewerSide: "home" | "away";
  proposedBy: "home" | "away" | null;
  submitting: boolean;
  onPropose: () => void;
  onRespond: (accept: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { t } = useI18n();

  // RAU-43: a PENDING proposal from the rival opens the explanatory modal
  // (the proposer's waiting copy below stays inline, no modal).
  if (proposedBy != null && proposedBy !== viewerSide) {
    return (
      <IncomingEventModal
        ariaLabel={t("match.concede.modalAria")}
        title={t("match.concede.rivalSurrenders")}
        body={<p className="text-sm text-slate-600">{t("match.concede.modalBody")}</p>}
        actions={
          <>
            <button
              type="button"
              onClick={() => onRespond(false)}
              disabled={submitting}
              className="rounded-[4px] border border-red bg-panel px-3 py-1.5 text-[11px] font-black uppercase tracking-[0.05em] text-red hover:bg-error-fill disabled:opacity-50"
            >
              {t("match.concede.reject")}
            </button>
            <button
              type="button"
              onClick={() => onRespond(true)}
              disabled={submitting}
              className="rounded-[4px] bg-red px-3 py-1.5 text-[11px] font-black uppercase tracking-[0.05em] text-white hover:bg-red-hover disabled:opacity-50"
            >
              {t("match.concede.accept")}
            </button>
          </>
        }
      />
    );
  }

  if (proposedBy === viewerSide) {
    return (
      <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#ffd9e0]">
        {t("match.concede.waiting")}
      </span>
    );
  }

  if (confirming) {
    return (
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#ffd9e0]">
          {t("match.concede.confirm")}
        </span>
        <button
          type="button"
          onClick={() => {
            setConfirming(false);
            onPropose();
          }}
          disabled={submitting}
          className="rounded-[4px] bg-red px-2.5 py-1.5 text-[11px] font-black uppercase tracking-[0.05em] text-white hover:bg-red-hover disabled:opacity-50"
        >
          {t("match.concede.yes")}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={submitting}
          className="rounded-[4px] border border-red bg-panel px-2.5 py-1.5 text-[11px] font-black uppercase tracking-[0.05em] text-red hover:bg-error-fill disabled:opacity-50"
        >
          {t("common.cancel")}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      disabled={submitting}
      className="rounded-[4px] border border-red bg-panel px-2.5 py-1.5 text-[11px] font-black uppercase tracking-[0.05em] text-red hover:bg-error-fill disabled:opacity-50"
    >
      {t("match.concede.action")}
    </button>
  );
}

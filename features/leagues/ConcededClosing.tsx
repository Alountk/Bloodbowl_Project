"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import type { MatchDetail } from "./api";
import { MatchResolveModal } from "./MatchResolveModal";

/**
 * The closing of a conceded match with no report yet. The server closes its
 * fixture at once, so `submitResult` (the acta closing) refuses it: only the
 * legacy resolution wizard's commands can report it.
 */
export function ConcededClosing({
  detail,
  defaultOpen,
  onRefresh,
}: {
  detail: MatchDetail;
  /** True when the match was conceded while this screen was up. */
  defaultOpen: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-red bg-panel px-3.5 py-2">
        <div className="min-w-0">
          <p className="text-sm font-bold text-navy">{t("match.resolve.resumeTitle")}</p>
          <p className="text-xs text-slate-600">{t("match.resolve.resumeHint")}</p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="bg-navy px-3 py-1.5 text-xs font-bold text-white hover:bg-navy-hover"
        >
          {t("match.resolve.resumeAction")}
        </button>
      </div>
      {open ? (
        <MatchResolveModal open detail={detail} onClose={() => setOpen(false)} onNominated={onRefresh} />
      ) : null}
    </>
  );
}

"use client";

import { useI18n } from "@/lib/i18n";

/**
 * Rulebook-styled confirmation modal for archiving (soft-deleting) a team.
 * Controlled by the parent: `team` is the pending team or `null` to close.
 *
 * When `guardMessage` is set (an archive was blocked with a 409 "expel from
 * league first"), the modal swaps the destructive copy and Confirm/Cancel pair
 * for the guard message and a single "Entendido" acknowledgement button. The
 * team is NOT removed — the parent keeps the list state and closes via onCancel.
 */
export function TeamDeleteModal({
  team,
  onCancel,
  onConfirm,
  guardMessage = null,
}: {
  team: { id: string; name: string } | null;
  onCancel: () => void;
  onConfirm: (id: string) => void;
  guardMessage?: string | null;
}) {
  const { t } = useI18n();
  if (!team) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-team-dialog-title"
        className="w-full max-w-sm border border-slate-200 bg-panel p-6 shadow-xl"
      >
        <h2
          id="delete-team-dialog-title"
          className="text-[15px] font-extrabold text-navy"
        >
          {team.name}
        </h2>
        {guardMessage ? (
          <>
            <p role="alert" className="mt-2 text-sm text-slate-600">
              {guardMessage}
            </p>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-md bg-navy px-3 py-1.5 text-sm font-semibold text-white hover:bg-navy-hover"
              >
                {t("common.understood")}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-600">
              {t("teams.deleteWarning")}
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-slate-400"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={() => onConfirm(team.id)}
                className="rounded-md bg-red px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-hover"
              >
                {t("common.delete")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

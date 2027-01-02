"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { setPublicMatches } from "./api";

/** The owner's opt-in to list this league's matches of the day to anyone. */
export function PublicMatchesToggle({ leagueId, initial }: { leagueId: string; initial: boolean }) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const change = async (next: boolean) => {
    setValue(next);
    setBusy(true);
    setFailed(false);
    try {
      await setPublicMatches(leagueId, next);
    } catch {
      setValue(!next);
      setFailed(true);
    }
    setBusy(false);
  };

  return (
    <div className="mb-5 rounded-md border border-border bg-panel p-4">
      <label className="flex min-h-11 items-center gap-3 text-sm font-semibold text-slate-900">
        <input
          type="checkbox"
          checked={value}
          disabled={busy}
          aria-describedby="public-matches-hint"
          onChange={(event) => void change(event.target.checked)}
          className="h-5 w-5"
        />
        {t("leagues.publicMatches")}
      </label>
      <p id="public-matches-hint" className="text-[13px] text-slate-600">
        {t("leagues.publicMatchesHint")}
      </p>
      {failed && (
        <p role="alert" className="text-sm text-red-600">
          {t("leagues.publicMatchesError")}
        </p>
      )}
    </div>
  );
}

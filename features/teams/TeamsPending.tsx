"use client";

import { useApp } from "@/app/providers/AppProvider";
import { LoadError, LoadSkeleton } from "@/components/LoadState";
import { useI18n } from "@/lib/i18n";

/** What a team screen shows until the team store has answered. */
export function TeamsPending() {
  const { loadFailed, retryLoad } = useApp();
  const { t } = useI18n();
  return loadFailed ? (
    <LoadError message={t("teams.loadError")} onRetry={retryLoad} />
  ) : (
    <LoadSkeleton label={t("teams.loading")} />
  );
}

"use client";

import Link from "next/link";
import { buttonClass } from "@/components/tactical/Button";
import { useI18n } from "@/lib/i18n";
import { LocaleSwitcher } from "@/lib/i18n/LocaleSwitcher";
import { OpenMatches } from "./OpenMatches";
import { ReleaseNews } from "./ReleaseNews";

/** The redesigned home for a visitor without a session. */
export function PublicHome() {
  const { t } = useI18n();

  return (
    <div className="min-h-screen bg-tac-surface font-tac-body text-tac-text">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-tac-line bg-tac-panel px-4 py-3">
        <h1 className="font-tac-display text-tac-title font-bold uppercase text-tac-cyan">Bloodbowl Teams</h1>
        <div className="flex items-center gap-2">
          <LocaleSwitcher />
          <Link href="/login" className={buttonClass("secondary", "sm")}>
            {t("hud.public.login")}
          </Link>
          <Link href="/signup" className={buttonClass("primary", "sm")}>
            {t("hud.public.signup")}
          </Link>
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-8 p-4 sm:p-6">
        <OpenMatches />
        <ReleaseNews />
      </main>
    </div>
  );
}

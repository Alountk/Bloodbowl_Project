"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { BottomNav, TopNav, type NavItem } from "@/components/tactical/Navigation";
import { Dialog } from "@/components/tactical/Feedback";
import { Button, buttonClass } from "@/components/tactical/Button";
import { useI18n } from "@/lib/i18n";
import { LocaleSwitcher } from "@/lib/i18n/LocaleSwitcher";
import { ThemeSwitcher } from "@/lib/theme/ThemeSwitcher";
import { logout } from "@/lib/auth/logout";

/** Chrome of the redesigned screens: top bar from tablet up, bottom bar on phones. */
export function HudShell({ active, children }: { active: string; children: ReactNode }) {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);

  const items: NavItem[] = [
    { href: "/", label: t("hud.nav.home"), icon: "home" },
    { href: "/leagues", label: t("hud.nav.competitions"), icon: "trophy" },
    { href: "/matches", label: t("hud.nav.matches"), icon: "ball" },
    { href: "/teams", label: t("hud.nav.teams"), icon: "teams" },
  ];
  const openMore = () => setMoreOpen(true);

  return (
    <div className="flex min-h-screen flex-col bg-tac-surface font-tac-body text-tac-text">
      <header className="flex items-center justify-between gap-4 border-b border-tac-line bg-tac-panel">
        <Link href="/" className="px-4 py-3 font-tac-display text-tac-title font-bold uppercase text-tac-cyan">
          Bloodbowl Teams
        </Link>
        <div className="hidden items-center md:flex">
          <TopNav label={t("nav.main")} items={items} active={active} />
          <Button variant="ghost" size="sm" onClick={openMore} className="mr-2">
            {t("hud.nav.more")}
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 p-4 pb-24 sm:p-6 md:pb-6">{children}</main>

      <div className="fixed inset-x-0 bottom-0 z-30 md:hidden">
        <BottomNav
          label={t("nav.main")}
          items={[...items, { href: "#more", label: t("hud.nav.more"), icon: "more", onSelect: openMore }]}
          active={active}
        />
      </div>

      <Dialog open={moreOpen} title={t("hud.nav.more")} closeLabel={t("hud.close")} onClose={() => setMoreOpen(false)}>
        <div className="grid gap-3">
          <Link href="/profile" className={buttonClass("secondary")}>
            {t("hud.more.profile")}
          </Link>
          <Link href="/demo/partido" className={buttonClass("secondary")}>
            {t("hud.more.demo")}
          </Link>
          <ThemeSwitcher />
          <LocaleSwitcher />
          <Button variant="danger" onClick={() => void logout()}>
            {t("topbar.logout")}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useI18n } from "@/lib/i18n";
import { can } from "@/lib/permissions";
import { LocaleSwitcher } from "@/lib/i18n/LocaleSwitcher";
import { ThemeSwitcher } from "@/lib/theme/ThemeSwitcher";
import { AuthModal } from "@/features/auth/AuthModal";

/** 
 * Nav links shared by the desktop bar and the mobile drawer (home chrome).
 * Teams and Matches both ship now that their dedicated pages exist. The
 * developer Rulesets link is appended below for developer sessions.
 */
const NAV_LINKS = [
  { href: "/teams", key: "nav.teams" },
  { href: "/leagues", key: "nav.leagues" },
  { href: "/matches", key: "nav.matches" },
] as const;

interface AppNavProps {
  /** True when a session is present: shows the avatar + user menu instead of Sign in. */
  authenticated?: boolean;
  /** Logout handler wired by the shell (signs out, then navigates home). */
  onLogout?: () => void;
  /** Public variant: renders the "Sign in" button that opens the auth modal. */
  showSignIn?: boolean;
}

/**
 * Unified landing-style navigation, shared by the landing (public variant) and
 * the app shell. Navy bar with logo + links + a right slot (Sign in → AuthModal,
 * or avatar + name with a Perfil / Cerrar sesión menu). Mobile uses a hamburger
 * that opens the same drawer, which also hosts the auth action, the theme
 * switcher and the locale switcher. Owns the drawer + auth modal state.
 */
export function AppNav({
  authenticated = false,
  onLogout,
  showSignIn = false,
}: AppNavProps) {
  const { t } = useI18n();
  const { data: session } = useSession();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);

  // RAU-52: the dev links follow the DB role's PERMISSIONS (the JWT role is a
  // login-time snapshot, enough to decide which nav links to show).
  const role = session?.user?.role ?? null;
  const links: { href: string; label: string }[] = [
    ...NAV_LINKS.map((link) => ({ href: link.href, label: t(link.key) })),
    ...(can(role, "rulesets.dev") ? [{ href: "/dev/rulesets", label: t("nav.devRulesets") }] : []),
    ...(can(role, "users.manage") ? [{ href: "/dev/users", label: t("nav.devUsers") }] : []),
  ];
  // `||` (not `??`): an EMPTY name must fall back to the email so the pill
  // never renders blank/"?" for accounts registered without a name.
  const displayName = session?.user?.name?.trim() || session?.user?.email || "?";

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const openAuth = () => {
    setAuthOpen(true);
    setDrawerOpen(false);
  };

  return (
    <>
      <header className="bg-navy text-white">
        <div className="flex items-center gap-2 px-4 py-3 sm:gap-3 sm:px-5">
          <button
            type="button"
            aria-label={t("nav.openMenu")}
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center bg-white/10 text-[20px] leading-none xl:hidden"
          >
            ☰
          </button>

          <Link href="/" className="shrink-0 whitespace-nowrap text-[18px] font-black tracking-[0.02em]">
            <span aria-hidden="true">🏈</span>{" "}
            <span className="sr-only sm:not-sr-only">Blood Bowl Teams</span>
          </Link>

          <nav aria-label={t("nav.main")} className="ml-4 hidden items-center gap-1 md:flex">
            {links.map((link) => (
              <Link
                key={`${link.href}:${link.label}`}
                href={link.href}
                className="rounded-none px-2 py-1 text-[13px] text-border-subtle hover:bg-white/10 hover:text-white"
              >
                {link.label}
              </Link>
            ))}
          </nav>

          <div className="flex-1" />

          <div className="hidden items-center gap-2 xl:flex">
            <ThemeSwitcher />
            <LocaleSwitcher />
          </div>

          {authenticated ? (
            <div className="hidden md:block">
              <UserMenu displayName={displayName} onLogout={onLogout} />
            </div>
          ) : showSignIn ? (
            <button
              type="button"
              onClick={() => setAuthOpen(true)}
              className="rounded-none bg-red px-3.5 py-1.5 text-[13px] font-extrabold text-white hover:bg-red-hover-bright"
            >
              {t("nav.signIn")}
            </button>
          ) : null}
        </div>
      </header>

      {drawerOpen ? (
        <>
          {/* Scrim: renders behind the drawer; click closes. */}
          <button
            type="button"
            aria-label={t("nav.closeMenu")}
            data-testid="drawer-scrim"
            onClick={() => setDrawerOpen(false)}
            className="fixed inset-0 z-40 bg-slate-900/45 xl:hidden"
          />
          <aside
            aria-label={t("nav.mobile")}
            className="fixed left-0 top-0 bottom-0 z-50 flex w-60 shrink-0 flex-col overflow-y-auto border-r border-slate-200 bg-panel p-4 shadow-xl"
          >
            <p className="mb-6 flex items-center gap-2">
              <span className="text-[18px] font-black tracking-tight text-navy">
                BLOODBOWL
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wide text-red">
                {t("nav.brandSuffix")}
              </span>
            </p>
            {/* From md up the bar already shows these links. */}
            <nav className="flex flex-col gap-1 md:hidden">
              {links.map((link) => (
                <Link
                  key={`${link.href}:${link.label}`}
                  href={link.href}
                  onClick={() => setDrawerOpen(false)}
                  className="rounded-none px-3 py-2 text-sm font-bold text-navy hover:bg-slate-100"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
            <div className="mt-auto flex flex-col gap-3 pt-4">
              {authenticated ? (
                <>
                  <Link
                    href="/profile"
                    onClick={() => setDrawerOpen(false)}
                    className="rounded-none px-3 py-2 text-sm font-bold text-navy hover:bg-slate-100"
                  >
                    {t("nav.profile")}
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onLogout?.();
                    }}
                    className="rounded-none px-3 py-2 text-left text-sm font-bold text-red hover:bg-slate-100"
                  >
                    {t("topbar.logout")}
                  </button>
                </>
              ) : showSignIn ? (
                <button
                  type="button"
                  onClick={openAuth}
                  className="rounded-none bg-red px-3 py-2 text-[13px] font-extrabold text-white hover:bg-red-hover-bright"
                >
                  {t("nav.signIn")}
                </button>
              ) : null}
              <ThemeSwitcher />
              <LocaleSwitcher />
            </div>
          </aside>
        </>
      ) : null}

      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
}

/** Logged-in avatar + coach name pill with a Perfil / Cerrar sesión dropdown. */
function UserMenu({ displayName, onLogout }: { displayName: string; onLogout?: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const initial = (displayName.trim()[0] ?? "?").toUpperCase();

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-label={t("nav.userMenu")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-none bg-white/10 px-2 py-1.5 hover:bg-white/20"
      >
        <span className="grid h-7 w-7 place-items-center rounded-full bg-red text-[12px] font-black text-white">
          {initial}
        </span>
        <span className="hidden max-w-[16ch] truncate text-[13px] font-bold lg:inline">{displayName}</span>
      </button>
      {open ? (
        <div className="absolute right-0 top-full z-50 mt-2 w-44 border border-slate-200 bg-panel text-slate-900 shadow-lg">
          <Link
            href="/profile"
            onClick={() => setOpen(false)}
            className="block px-3 py-2 text-sm font-semibold text-navy hover:bg-slate-100"
          >
            {t("nav.profile")}
          </Link>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onLogout?.();
            }}
            className="block w-full px-3 py-2 text-left text-sm font-semibold text-red hover:bg-slate-100"
          >
            {t("topbar.logout")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

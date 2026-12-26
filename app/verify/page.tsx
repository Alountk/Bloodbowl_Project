"use client";

import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n";

const fieldClass =
  "w-full rounded-none border-[1.5px] border-slate-200 bg-panel px-3 py-2.5 text-base text-slate-900 outline-none focus:border-navy";
const labelClass = "mb-1 block text-[11px] font-extrabold uppercase tracking-[0.04em] text-slate-500";

/**
 * Activation landing page for the mailed link `${APP_URL}/verify?token=…&email=…`
 * (issue #197). The mail promises that EITHER the typed code OR this link
 * activates the account, so the route must be reachable WITHOUT a session —
 * `resolveAuthGate` lists `/verify` as public, and an anonymous click must not
 * bounce to `/login`.
 *
 * Nothing is sent until the password is submitted: the link only proves who
 * reads the mailbox (see `passwordMatches`), and a mail scanner opening it must
 * not activate anything. A wrong password and a dead token get the same copy
 * (the endpoint has no oracle and the page must not invent one).
 */
function VerifyToken() {
  const params = useSearchParams();
  const token = params.get("token");
  const email = params.get("email");
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  // A link without its pair can never match the stored hash (it is
  // domain-separated by the address) — fail up front.
  const [outcome, setOutcome] = useState<"form" | "ok" | "dead">(
    token && email ? "form" : "dead",
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSending(true);
    try {
      const response = await fetch("/api/auth/verify/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, email, password }),
      });
      if (response.ok) return setOutcome("ok");
      // Only a 400 is about the password or the link; the rest is transient.
      if (response.status === 400) return setError(t("auth.verify.linkRejected"));
      setError(
        t(response.status === 429 ? "auth.verify.linkThrottled" : "auth.verify.linkUnavailable"),
      );
    } catch {
      setError(t("auth.verify.linkUnavailable"));
    } finally {
      setIsSending(false);
    }
  }

  const signInLink = (
    <Link href="/login" className="font-bold text-navy underline-offset-2 hover:underline">
      {t("auth.verify.linkSignIn")}
    </Link>
  );

  return (
    <main className="flex min-h-screen items-start justify-center bg-background px-4 py-16">
      <div className="w-full max-w-[400px] bg-panel">
        <header className="bg-navy px-4 py-3.5 text-white">
          <p className="text-[15px] font-extrabold">{t("auth.verify.title")}</p>
        </header>
        {outcome === "form" ? (
          <form onSubmit={handleSubmit} noValidate className="space-y-3 p-4">
            <p className="text-sm text-slate-600">{t("auth.verify.linkPrompt")}</p>
            <div>
              <label htmlFor="verify-password" className={labelClass}>
                {t("auth.verify.linkPassword")}
              </label>
              <input
                id="verify-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={fieldClass}
              />
            </div>
            {error ? (
              <p role="alert" className="text-sm text-red">
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={isSending || !password}
              className="w-full rounded-none bg-navy px-3 py-2.5 text-sm font-extrabold text-white disabled:opacity-50"
            >
              {t("auth.verify.linkActivate")}
            </button>
            <p className="text-sm">{signInLink}</p>
          </form>
        ) : (
          <div role="status" aria-live="polite" className="space-y-3 p-4 text-sm text-slate-600">
            <p>{t(outcome === "ok" ? "auth.verify.linkOk" : "auth.verify.linkFailed")}</p>
            {signInLink}
          </div>
        )}
      </div>
    </main>
  );
}

/** Suspense shell: `useSearchParams` needs a boundary for static rendering. */
export default function VerifyPage() {
  return (
    <Suspense fallback={null}>
      <VerifyToken />
    </Suspense>
  );
}

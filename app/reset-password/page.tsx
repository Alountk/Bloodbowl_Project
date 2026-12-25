"use client";

import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { isPasswordAcceptable } from "@/lib/password";
import { INVALID_RESET_LINK_CODE } from "@/lib/passwordReset";

const fieldClass =
  "w-full rounded-none border-[1.5px] border-slate-200 bg-panel px-3 py-2.5 text-base text-slate-900 outline-none focus:border-navy";
const labelClass = "mb-1 block text-[11px] font-extrabold uppercase tracking-[0.04em] text-slate-500";

/**
 * Landing page for the mailed link `/reset-password?token=…&email=…`. Public:
 * the token is the proof. Nothing is sent until the coach submits, so opening
 * the link (or a mail scanner doing so) does not consume it.
 */
function ResetPassword() {
  const params = useSearchParams();
  const token = params.get("token");
  const email = params.get("email");
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [outcome, setOutcome] = useState<"form" | "done" | "dead">(
    token && email ? "form" : "dead",
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isPasswordAcceptable(password)) return setError(t("auth.reset.length"));
    if (password !== confirm) return setError(t("auth.reset.mismatch"));
    setError(null);
    setIsSaving(true);
    try {
      const response = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, token, password }),
      });
      if (response.ok) return setOutcome("done");
      const body = await response.json().catch(() => null);
      if (body?.code === INVALID_RESET_LINK_CODE) return setOutcome("dead");
      setError(t("auth.reset.failed"));
    } catch {
      setError(t("auth.reset.failed"));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <main className="flex min-h-screen items-start justify-center bg-background px-4 py-16">
      <div className="w-full max-w-[400px] bg-panel">
        <header className="bg-navy px-4 py-3.5 text-white">
          <h1 className="text-[15px] font-extrabold">{t("auth.reset.title")}</h1>
        </header>
        {outcome === "form" ? (
          <form onSubmit={handleSubmit} noValidate className="space-y-3 p-4">
            <div>
              <label htmlFor="reset-password" className={labelClass}>
                {t("auth.reset.newPassword")}
              </label>
              <input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="reset-confirm" className={labelClass}>
                {t("auth.reset.confirm")}
              </label>
              <input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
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
              disabled={isSaving}
              className="w-full rounded-none bg-red px-4 py-3 text-sm font-extrabold text-white hover:bg-red-hover-bright disabled:opacity-60"
            >
              {t("auth.reset.submit")}
            </button>
          </form>
        ) : (
          <div role="status" className="space-y-3 p-4 text-sm text-slate-600">
            <p>{t(outcome === "done" ? "auth.reset.done" : "auth.reset.dead")}</p>
            <Link href="/login" className="font-bold text-navy underline-offset-2 hover:underline">
              {t("auth.verify.linkSignIn")}
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

/** Suspense shell: `useSearchParams` needs a boundary for static rendering. */
export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPassword />
    </Suspense>
  );
}

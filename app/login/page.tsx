"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthModal } from "@/features/auth/AuthModal";
import { useI18n } from "@/lib/i18n";

/**
 * Fallback sign-in page. The unified nav opens the AuthModal directly; this
 * route stays as a deep-link/redirect target (protected routes bounce here and
 * the proxy sends authenticated users home). Mounts the same reusable modal.
 */
export default function SignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

function SignIn() {
  const router = useRouter();
  const { t } = useI18n();
  const passwordChanged = useSearchParams().get("passwordChanged") === "1";
  return (
    <AuthModal
      open
      asPage
      initialMode="login"
      notice={passwordChanged ? t("auth.passwordChanged") : undefined}
      onClose={() => router.push("/")}
    />
  );
}

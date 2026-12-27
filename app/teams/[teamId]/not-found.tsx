"use client";

import { useI18n } from "@/lib/i18n";

import Link from "next/link";

export default function TeamNotFound() {
  const { t } = useI18n();
  return (
    <main className="mx-auto max-w-[900px] border border-slate-200 bg-panel p-8">
      <h2 className="border-b-[3px] border-red pb-1.5 text-2xl font-black text-navy">
        {t("teams.notFound")}
      </h2>
      <p className="mt-3 text-sm text-slate-600">
        {t("teams.notFoundBody")}
      </p>
      <Link
        href="/"
        className="mt-4 inline-block bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-hover"
      >
        {t("teams.back")}
      </Link>
    </main>
  );
}

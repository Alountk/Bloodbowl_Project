"use client";

import { useI18n } from "@/lib/i18n";

/** Placeholder shaped like the content on its way: white panels, grey bars. */
export function LoadSkeleton({ label, items = 3 }: { label: string; items?: number }) {
  return (
    <div role="status" aria-label={label} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: items }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="animate-pulse border border-slate-200 bg-panel p-4 motion-reduce:animate-none"
        >
          <div className="h-4 w-2/3 bg-slate-200" />
          <div className="mt-3 h-3 w-1/2 bg-slate-200" />
          <div className="mt-2 h-3 w-1/3 bg-slate-200" />
        </div>
      ))}
    </div>
  );
}

/** A failed load, said plainly, with a way to try again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="border border-slate-200 bg-panel p-8 text-center">
      <p className="text-sm text-red-600">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-block bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-hover"
      >
        {t("common.retry")}
      </button>
    </div>
  );
}

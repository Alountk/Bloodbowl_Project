"use client";

import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  open: boolean;
  title: string;
  closeLabel: string;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
}

export function Dialog({ open, ...rest }: DialogProps) {
  return open ? <OpenDialog {...rest} /> : null;
}

function OpenDialog({ title, closeLabel, onClose, actions, children }: Omit<DialogProps, "open">) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => opener?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return onClose();
    if (event.key !== "Tab") return;
    const items = ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (!items?.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const leaving = event.shiftKey
      ? document.activeElement === first || document.activeElement === ref.current
      : document.activeElement === last;
    if (!leaving) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-tac-void/80 p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="max-h-full w-full max-w-md overflow-y-auto border border-tac-cyan/60 bg-tac-panel p-5 font-tac-body text-tac-text focus:outline-none"
      >
        <header className="flex items-center justify-between gap-3 border-b border-tac-line pb-3">
          <h2 id={titleId} className="font-tac-display text-tac-title font-semibold uppercase">
            {title}
          </h2>
          <button
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            className="grid size-11 place-items-center text-tac-muted focus-visible:outline-2 focus-visible:outline-tac-cyan"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="py-4 text-sm text-tac-muted">{children}</div>
        {actions && <footer className="flex flex-wrap justify-end gap-3">{actions}</footer>}
      </div>
    </div>
  );
}

export function Toast({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex gap-3 border border-tac-line border-l-4 border-l-tac-cyan bg-tac-raised p-4 font-tac-body text-tac-text">
      <Icon name="check" className="size-5 shrink-0 text-tac-cyan" />
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider">{title}</p>
        {children && <p className="text-sm text-tac-muted">{children}</p>}
      </div>
    </div>
  );
}

export function ErrorNotice({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 border border-tac-crimson bg-tac-crimson/10 p-4 font-tac-body">
      <Icon name="alert" className="size-5 shrink-0 text-tac-error" />
      <p className="min-w-0 flex-1 text-sm text-tac-error">{message}</p>
      {onRetry && retryLabel && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 border border-tac-line bg-tac-panel p-8 text-center font-tac-body text-tac-text">
      <Icon name="ball" className="size-8 text-tac-muted" />
      <p className="font-tac-display text-tac-title font-semibold uppercase">{title}</p>
      {children && <p className="max-w-sm text-sm text-tac-muted">{children}</p>}
      {action}
    </div>
  );
}

export function Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="grid gap-3">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="h-16 animate-pulse bg-tac-raised motion-reduce:animate-none" />
      ))}
    </div>
  );
}

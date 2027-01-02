import Link from "next/link";
import type { KeyboardEvent } from "react";
import { Icon, type IconName } from "./Icon";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Opens something instead of navigating: the item renders as a button. */
  onSelect?: () => void;
}

interface NavProps {
  label: string;
  items: NavItem[];
  /** `href` of the current section. */
  active: string;
}

const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-tac-cyan";

export function TopNav({ label, items, active }: NavProps) {
  return (
    <nav aria-label={label} className="bg-tac-panel">
      <ul className="flex flex-wrap gap-6 px-4">
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={item.href === active ? "page" : undefined}
              className={`flex min-h-12 items-center border-b-2 text-sm font-semibold uppercase tracking-wider ${FOCUS} ${item.href === active ? "border-tac-cyan text-tac-cyan" : "border-transparent text-tac-muted hover:text-tac-text"}`}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Mobile bar; the caller decides where it sticks. */
export function BottomNav({ label, items, active }: NavProps) {
  return (
    <nav aria-label={label} className="border-t border-tac-line bg-tac-panel pb-[env(safe-area-inset-bottom)]">
      <ul className="flex">
        {items.map((item) => {
          const current = item.href === active;
          const className = `grid min-h-14 w-full justify-items-center gap-1 border-t-2 px-0.5 py-2 text-[0.625rem] font-semibold uppercase ${FOCUS} ${current ? "border-tac-cyan bg-tac-cyan/10 text-tac-cyan" : "border-transparent text-tac-muted"}`;
          const content = (
            <>
              <Icon name={item.icon} />
              <span className="max-w-full truncate">{item.label}</span>
            </>
          );
          return (
            <li key={item.href} className="min-w-0 flex-auto">
              {item.onSelect ? (
                <button type="button" onClick={item.onSelect} className={className}>
                  {content}
                </button>
              ) : (
                <Link href={item.href} aria-current={current ? "page" : undefined} className={className}>
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Tabs({
  label,
  tabs,
  selected,
  onSelect,
}: {
  label: string;
  tabs: { id: string; label: string }[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + tabs.length) % tabs.length;
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[next].focus();
    onSelect(tabs[next].id);
  };

  return (
    <div role="tablist" aria-label={label} className="no-scrollbar flex gap-6 overflow-x-auto border-b border-tac-line">
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === selected}
          tabIndex={tab.id === selected ? 0 : -1}
          onClick={() => onSelect(tab.id)}
          onKeyDown={(event) => move(event, index)}
          className={`min-h-11 shrink-0 border-b-2 text-sm font-semibold uppercase tracking-wider ${FOCUS} ${tab.id === selected ? "border-tac-cyan text-tac-cyan" : "border-transparent text-tac-muted"}`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

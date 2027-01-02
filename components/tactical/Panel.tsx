import type { HTMLAttributes } from "react";

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  /** `alert` frames live or urgent content in crimson. */
  tone?: "default" | "alert";
}

const CORNERS = {
  default: "before:border-tac-cyan after:border-tac-cyan",
  alert: "before:border-tac-crimson after:border-tac-crimson",
} as const;

/** Square HUD panel with two corner brackets. */
export function Panel({ tone = "default", className = "", children, ...rest }: PanelProps) {
  return (
    <section
      {...rest}
      className={`relative border border-tac-line bg-tac-panel p-4 text-tac-text before:pointer-events-none before:absolute before:-top-px before:-left-px before:size-3 before:border-t-2 before:border-l-2 after:pointer-events-none after:absolute after:-right-px after:-bottom-px after:size-3 after:border-r-2 after:border-b-2 ${CORNERS[tone]} ${className}`}
    >
      {children}
    </section>
  );
}

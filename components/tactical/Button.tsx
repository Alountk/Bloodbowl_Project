import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const BASE =
  "inline-flex items-center justify-center gap-2 border font-tac-body font-semibold uppercase tracking-wider transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tac-cyan-soft disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border-tac-cyan bg-tac-cyan text-tac-void enabled:hover:bg-tac-cyan-soft",
  secondary: "border-tac-cyan/50 bg-tac-raised text-tac-cyan enabled:hover:border-tac-cyan",
  ghost: "border-transparent bg-transparent text-tac-muted enabled:hover:bg-tac-raised",
  danger: "border-tac-crimson bg-tac-crimson text-white enabled:hover:bg-tac-crimson/80",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "min-h-9 px-3 text-tac-label",
  md: "min-h-11 px-5 text-sm",
  lg: "min-h-14 px-7 text-base",
};

/** Class list for a link that has to look like a button. */
export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md"): string {
  return `${BASE} ${VARIANTS[variant]} ${SIZES[size]}`;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Disables the button and shows a spinner; the label stays as the name. */
  loading?: boolean;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className = "",
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`${buttonClass(variant, size)} ${className}`}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
        />
      )}
      {children}
    </button>
  );
}

import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

const CONTROL =
  "min-h-11 w-full border bg-tac-void px-3 font-tac-body text-base text-tac-text placeholder:text-tac-faint focus-visible:outline-2 focus-visible:outline-tac-cyan disabled:opacity-50";

interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
}

function useField(hint?: string, error?: string) {
  const id = useId();
  const noteId = `${id}-note`;
  return {
    id,
    noteId,
    aria: {
      id,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": error || hint ? noteId : undefined,
    },
    border: error ? "border-tac-crimson" : "border-tac-line",
  };
}

function Field({
  id,
  noteId,
  label,
  hint,
  error,
  children,
}: FieldProps & { id: string; noteId: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-tac-label font-semibold uppercase tracking-wider text-tac-muted">
        {label}
      </label>
      {children}
      {(error || hint) && (
        <p id={noteId} className={`text-xs ${error ? "text-tac-error" : "text-tac-muted"}`}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  error,
  className = "",
  ...rest
}: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const { id, noteId, aria, border } = useField(hint, error);
  return (
    <Field id={id} noteId={noteId} label={label} hint={hint} error={error}>
      <input {...rest} {...aria} className={`${CONTROL} ${border} ${className}`} />
    </Field>
  );
}

export function SelectField({
  label,
  hint,
  error,
  className = "",
  children,
  ...rest
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const { id, noteId, aria, border } = useField(hint, error);
  return (
    <Field id={id} noteId={noteId} label={label} hint={hint} error={error}>
      <select {...rest} {...aria} className={`${CONTROL} ${border} ${className}`}>
        {children}
      </select>
    </Field>
  );
}

export function Checkbox({ label, ...rest }: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <label className="flex min-h-11 items-center gap-3 font-tac-body text-sm text-tac-text">
      <input {...rest} type="checkbox" className="size-5 accent-tac-cyan" />
      {label}
    </label>
  );
}

export function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex min-h-11 items-center gap-3 font-tac-body text-sm text-tac-text focus-visible:outline-2 focus-visible:outline-tac-cyan disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className={`flex h-6 w-11 border p-0.5 ${checked ? "justify-end border-tac-cyan bg-tac-cyan/30" : "justify-start border-tac-line bg-tac-void"}`}
      >
        <span className={`w-5 ${checked ? "bg-tac-cyan" : "bg-tac-faint"}`} />
      </span>
      {label}
    </button>
  );
}

const TONES = { default: "text-tac-text", cyan: "text-tac-cyan", gold: "text-tac-gold", alert: "text-tac-rose" } as const;

export function StatTile({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string | number;
  tone?: keyof typeof TONES;
}) {
  return (
    <dl className="border border-tac-line bg-tac-void p-3 font-tac-body">
      <dt className="text-tac-label font-semibold uppercase tracking-wider text-tac-muted">{label}</dt>
      <dd className={`mt-1 font-tac-display text-tac-headline font-bold ${TONES[tone]}`}>{value}</dd>
    </dl>
  );
}

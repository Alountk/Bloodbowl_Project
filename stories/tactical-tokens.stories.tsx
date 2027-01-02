import { onHud } from "../components/tactical/story";

const COLORS = [
  ["void", "bg-tac-void"],
  ["surface", "bg-tac-surface"],
  ["panel", "bg-tac-panel"],
  ["raised", "bg-tac-raised"],
  ["bright", "bg-tac-bright"],
  ["text", "bg-tac-text"],
  ["muted", "bg-tac-muted"],
  ["faint", "bg-tac-faint"],
  ["line", "bg-tac-line"],
  ["cyan", "bg-tac-cyan"],
  ["cyan-soft", "bg-tac-cyan-soft"],
  ["on-cyan", "bg-tac-on-cyan"],
  ["crimson", "bg-tac-crimson"],
  ["rose", "bg-tac-rose"],
  ["gold", "bg-tac-gold"],
  ["error", "bg-tac-error"],
] as const;

const TYPE = [
  ["display", "font-tac-display text-tac-display font-bold uppercase"],
  ["headline", "font-tac-display text-tac-headline font-semibold uppercase"],
  ["title", "font-tac-display text-tac-title font-semibold uppercase"],
  ["body", "font-tac-body text-sm"],
  ["label", "font-tac-body text-tac-label font-semibold uppercase tracking-wider"],
] as const;

export default { title: "Tactical/Tokens", decorators: [onHud] };

export const Colors = {
  render: () => (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {COLORS.map(([name, swatch]) => (
        <li key={name} className="border border-tac-line p-2 text-tac-label">
          <div className={`h-12 border border-tac-line ${swatch}`} />
          <span className="mt-2 block">tac-{name}</span>
        </li>
      ))}
    </ul>
  ),
};

export const Typography = {
  render: () => (
    <div className="grid gap-4">
      {TYPE.map(([name, classes]) => (
        <p key={name} className={classes}>
          {name}: Clasificación general 1.050k
        </p>
      ))}
    </div>
  ),
};

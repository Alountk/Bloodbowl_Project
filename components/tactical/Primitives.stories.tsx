import { Badge } from "./Badge";
import { Button, type ButtonVariant } from "./Button";
import { Icon, type IconName } from "./Icon";
import { Panel } from "./Panel";
import { onHud } from "./story";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger"];
const ICONS: IconName[] = ["home", "trophy", "ball", "teams", "more", "search", "check", "alert", "close"];

export default { title: "Tactical/Primitives", decorators: [onHud] };

export const Buttons = {
  render: () => (
    <div className="grid gap-4">
      {VARIANTS.map((variant) => (
        <div key={variant} className="flex flex-wrap items-center gap-3">
          <Button variant={variant}>{variant}</Button>
          <Button variant={variant} disabled>
            Disabled
          </Button>
          <Button variant={variant} loading>
            Loading
          </Button>
          <Button variant={variant} size="sm">
            Small
          </Button>
          <Button variant={variant} size="lg">
            Large
          </Button>
        </div>
      ))}
    </div>
  ),
};

export const Badges = {
  render: () => (
    <div className="flex flex-wrap gap-3">
      <Badge tone="open">Abierta</Badge>
      <Badge tone="playing">En juego</Badge>
      <Badge tone="finished">Finalizada</Badge>
      <Badge tone="live">En directo</Badge>
    </div>
  ),
};

export const Panels = {
  render: () => (
    <div className="grid gap-4 sm:grid-cols-2">
      <Panel>Default panel</Panel>
      <Panel tone="alert">Alert panel</Panel>
    </div>
  ),
};

export const Icons = {
  render: () => (
    <ul className="flex flex-wrap gap-4">
      {ICONS.map((name) => (
        <li key={name} className="grid justify-items-center gap-2 text-tac-label text-tac-cyan">
          <Icon name={name} className="size-6" />
          {name}
        </li>
      ))}
    </ul>
  ),
};

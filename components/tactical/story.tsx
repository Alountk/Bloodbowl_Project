import type { ComponentType } from "react";

/** Dark canvas every Tactical Broadcast story renders on. */
export function onHud(Story: ComponentType) {
  return (
    <div className="bg-tac-surface p-6 font-tac-body text-tac-text">
      <Story />
    </div>
  );
}

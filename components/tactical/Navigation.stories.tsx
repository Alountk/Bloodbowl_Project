import { useState } from "react";
import { BottomNav, Tabs, TopNav, type NavItem } from "./Navigation";
import { onHud } from "./story";

const ITEMS: NavItem[] = [
  { href: "/", label: "Inicio", icon: "home" },
  { href: "/leagues", label: "Competiciones", icon: "trophy" },
  { href: "/matches", label: "Partidos", icon: "ball" },
  { href: "/teams", label: "Equipos", icon: "teams" },
  { href: "/more", label: "Más", icon: "more" },
];

export default { title: "Tactical/Navigation", decorators: [onHud] };

export const Top = { render: () => <TopNav label="Principal" items={ITEMS} active="/" /> };
export const Bottom = { render: () => <BottomNav label="Principal" items={ITEMS} active="/leagues" /> };

function TabsDemo() {
  const [selected, setSelected] = useState("info");
  return (
    <Tabs
      label="Liga"
      tabs={["info", "news", "teams", "calendar", "stats"].map((id) => ({ id, label: id }))}
      selected={selected}
      onSelect={setSelected}
    />
  );
}

export const LeagueTabs = { render: () => <TabsDemo /> };

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BottomNav, Tabs, TopNav, type NavItem } from "./Navigation";

const ITEMS: NavItem[] = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/leagues", label: "Competitions", icon: "trophy" },
];
const TABS = [
  { id: "info", label: "Info" },
  { id: "news", label: "News" },
  { id: "teams", label: "Teams" },
];

describe("TopNav and BottomNav", () => {
  it.each([
    ["TopNav", TopNav],
    ["BottomNav", BottomNav],
  ])("%s marks only the active link as the current page", (_name, Nav) => {
    render(<Nav label="Main" items={ITEMS} active="/leagues" />);
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Competitions" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBeNull();
  });
});

describe("Tabs", () => {
  it("selects the clicked tab", () => {
    const onSelect = vi.fn();
    render(<Tabs label="League" tabs={TABS} selected="info" onSelect={onSelect} />);
    expect(screen.getByRole("tab", { name: "Info" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "News" }));
    expect(onSelect).toHaveBeenCalledWith("news");
  });

  it("moves with the arrow keys and wraps around", () => {
    const onSelect = vi.fn();
    render(<Tabs label="League" tabs={TABS} selected="info" onSelect={onSelect} />);
    const info = screen.getByRole("tab", { name: "Info" });
    fireEvent.keyDown(info, { key: "ArrowLeft" });
    expect(onSelect).toHaveBeenLastCalledWith("teams");
    fireEvent.keyDown(info, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("news");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "News" }));
    expect(screen.getByRole("tab", { name: "News" }).getAttribute("tabindex")).toBe("-1");
  });
});

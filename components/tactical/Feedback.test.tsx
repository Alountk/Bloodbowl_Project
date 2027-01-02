import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog, EmptyState, ErrorNotice, Skeleton, Toast } from "./Feedback";

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog
        open={open}
        title="Confirm report"
        closeLabel="Close"
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
        actions={<button type="button">Validate</button>}
      >
        Validate 2-1?
      </Dialog>
    </>
  );
}

const openDialog = () => {
  const trigger = screen.getByRole("button", { name: "Open" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
};

describe("Dialog", () => {
  it("is a named modal that takes focus", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    openDialog();
    const dialog = screen.getByRole("dialog", { name: "Confirm report" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape and gives focus back", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const trigger = openDialog();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps Tab inside the dialog", () => {
    render(<Harness />);
    openDialog();
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByRole("button", { name: "Validate" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

describe("notices", () => {
  it("announces a toast politely", () => {
    render(<Toast title="Date confirmed">Friday 21:00</Toast>);
    expect(screen.getByRole("status").textContent).toBe("Date confirmedFriday 21:00");
  });

  it("alerts an error and retries", () => {
    const onRetry = vi.fn();
    render(<ErrorNotice message="Could not load" retryLabel="Retry" onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state with its action", () => {
    render(<EmptyState title="No matches" action={<a href="/x">Create</a>} />);
    expect(screen.getByText("No matches")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create" })).toBeTruthy();
  });

  it("names the loading skeleton", () => {
    render(<Skeleton label="Loading teams" />);
    expect(screen.getByRole("status", { name: "Loading teams" })).toBeTruthy();
  });
});

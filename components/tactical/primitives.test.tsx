import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Panel } from "./Panel";

describe("Button", () => {
  it("is a non-submitting button that runs its action", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Confirm</Button>);
    const button = screen.getByRole("button", { name: "Confirm" });
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("blocks clicks and reports busy while loading", () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Sending
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Sending" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("styles each variant differently", () => {
    render(
      <>
        <Button variant="primary">a</Button>
        <Button variant="secondary">b</Button>
        <Button variant="ghost">c</Button>
        <Button variant="danger">d</Button>
      </>,
    );
    const classes = screen.getAllByRole("button").map((button) => button.className);
    expect(new Set(classes).size).toBe(4);
  });
});

describe("Badge, Panel and Icon", () => {
  it("renders the badge text", () => {
    render(<Badge tone="live">Live</Badge>);
    expect(screen.getByText("Live").textContent).toBe("Live");
  });

  it("names the panel region when it has a label", () => {
    render(<Panel aria-label="Standings">rows</Panel>);
    expect(screen.getByRole("region", { name: "Standings" }).textContent).toBe("rows");
  });

  it("hides icons from assistive technology", () => {
    const { container } = render(<Icon name="home" />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});

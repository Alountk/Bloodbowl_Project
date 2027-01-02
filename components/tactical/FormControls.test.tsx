import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Checkbox, SelectField, Switch, TextField } from "./FormControls";

describe("TextField and SelectField", () => {
  it("labels the input and links the hint", () => {
    render(<TextField label="Team name" hint="Shown in standings" />);
    const input = screen.getByLabelText("Team name");
    const hint = screen.getByText("Shown in standings");
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("marks the input invalid and links the error", () => {
    render(<TextField label="Budget" error="Over the limit" />);
    const input = screen.getByLabelText("Budget");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByText("Over the limit").id);
  });

  it("labels the select", () => {
    render(
      <SelectField label="Race" defaultValue="h">
        <option value="h">Humans</option>
      </SelectField>,
    );
    expect((screen.getByLabelText("Race") as HTMLSelectElement).value).toBe("h");
  });
});

describe("Checkbox and Switch", () => {
  it("toggles the checkbox by its label", () => {
    render(<Checkbox label="Accept rules" />);
    const box = screen.getByRole("checkbox", { name: "Accept rules" }) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);
  });

  it("reports the switch state and asks for the opposite one", () => {
    const onChange = vi.fn();
    render(<Switch label="Public matches" checked={false} onChange={onChange} />);
    const toggle = screen.getByRole("switch", { name: "Public matches" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

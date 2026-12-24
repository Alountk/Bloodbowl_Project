import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ResetPasswordPage from "./page";

const params = vi.hoisted(() => ({ value: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => params.value }));

const fetchMock = vi.fn();

beforeEach(() => {
  params.value = new URLSearchParams("token=abc&email=coach%40example.com");
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function submit(password: string, confirm = password) {
  render(<ResetPasswordPage />);
  fireEvent.change(screen.getByLabelText("Contraseña nueva"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Repite la contraseña"), { target: { value: confirm } });
  fireEvent.click(screen.getByRole("button", { name: "Guardar contraseña" }));
}

describe("ResetPasswordPage", () => {
  it("sends the link data with the new password and offers sign in", async () => {
    submit("BrandNewSecret1");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Contraseña cambiada/));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      email: "coach@example.com",
      token: "abc",
      password: "BrandNewSecret1",
    });
    expect(screen.getByRole("link", { name: "Iniciar sesión" }).getAttribute("href")).toBe("/login");
  });

  it.each([
    ["short", "short", "La contraseña debe tener entre 8 y 128 caracteres."],
    ["BrandNewSecret1", "Different1234", "Las contraseñas no coinciden."],
  ])("checks before sending: %s / %s", (password, confirm, message) => {
    submit(password, confirm);
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains a dead link and keeps the form for other failures", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ code: "invalid-reset-link" }) });
    submit("BrandNewSecret1");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/ya no sirve/));
    expect(screen.queryByLabelText("Contraseña nueva")).toBeNull();
  });

  it("keeps the form when the request fails", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    submit("BrandNewSecret1");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/No se pudo cambiar/));
    expect(screen.getByLabelText("Contraseña nueva")).toBeTruthy();
  });

  it("shows the dead-link message when the URL lacks the token", () => {
    params.value = new URLSearchParams();
    render(<ResetPasswordPage />);
    expect(screen.getByRole("status").textContent).toMatch(/ya no sirve/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

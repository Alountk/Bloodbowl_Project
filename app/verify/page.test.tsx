import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import VerifyPage from "./page";

const params = vi.hoisted(() => new URLSearchParams());
vi.mock("next/navigation", () => ({
  useSearchParams: () => params,
}));

/** POST answer for `/api/auth/verify/token`. */
const tokenOk = () => ({ ok: true, json: async () => ({ ok: true }) });
const tokenRejected = () => ({
  ok: false,
  status: 400,
  json: async () => ({ error: "Invalid or expired verification code" }),
});

describe("app/verify (mailed activation link)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    params.set("token", "tok-abc");
    params.set("email", "coach@example.com");
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    params.delete("token");
    params.delete("email");
  });

  const activate = (password = "SuperSecret123!") => {
    fireEvent.change(screen.getByLabelText("Tu contraseña"), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Activar cuenta" }));
  };

  it("sends nothing until the password is submitted", () => {
    render(
      <StrictMode>
        <VerifyPage />
      </StrictMode>,
    );

    // Opening the link (or a mail scanner doing so) must not activate anything.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("activates with the token pair and the password, once", async () => {
    fetchMock.mockResolvedValue(tokenOk());

    render(<VerifyPage />);
    activate();

    await waitFor(() =>
      expect(screen.getByText("Correo verificado. Ya puedes iniciar sesión.")).toBeTruthy(),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/verify/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          token: "tok-abc",
          email: "coach@example.com",
          password: "SuperSecret123!",
        }),
      }),
    );
    expect(screen.getByRole("link", { name: "Iniciar sesión" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it.each([
    [400, "No se ha podido activar. Revisa la contraseña; si el enlace ha caducado, inicia sesión para pedir un código nuevo."],
    [429, "Demasiados intentos. Espera unos minutos."],
  ])("keeps the form and explains a %s answer without leaking the body", async (status, copy) => {
    fetchMock.mockResolvedValue({ ...tokenRejected(), status });

    render(<VerifyPage />);
    activate("wrong-password");

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(copy));
    expect(screen.getByLabelText("Tu contraseña")).toBeTruthy();
    expect(screen.queryByText(/Invalid or expired/)).toBeNull();
    // The copy tells them to sign in, so the way there must be on screen.
    expect(screen.getByRole("link", { name: "Iniciar sesión" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it.each([
    ["a server error", () => Promise.resolve({ ...tokenRejected(), status: 500 })],
    ["a network failure", () => Promise.reject(new Error("offline"))],
  ])("does not blame the password on %s, and allows a retry", async (_case, answer) => {
    fetchMock.mockImplementationOnce(answer).mockResolvedValue(tokenOk());

    render(<VerifyPage />);
    activate();

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "No se ha podido activar ahora. Inténtalo de nuevo en un momento.",
      ),
    );
    activate();
    await waitFor(() =>
      expect(screen.getByText("Correo verificado. Ya puedes iniciar sesión.")).toBeTruthy(),
    );
  });

  it("fails without a POST when the link is missing its pair", async () => {
    params.delete("token");
    fetchMock.mockResolvedValue(tokenOk());

    render(<VerifyPage />);

    // The stored hash is domain-separated by the address, so a pair-less link
    // can never match — no point drawing from the shared attempt budget.
    expect(fetchMock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Este enlace de activación no es válido",
      ),
    );
  });
});

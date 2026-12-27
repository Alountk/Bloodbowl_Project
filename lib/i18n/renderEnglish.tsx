import type { ReactElement, ReactNode } from "react";
import { render as rawRender, type RenderOptions } from "@testing-library/react";
import { I18nProvider } from "./index";

const English = ({ children }: { children: ReactNode }) => (
  <I18nProvider initialLocale="en">{children}</I18nProvider>
);

/** `render` for tests that assert the English copy (the default without a provider is Spanish). */
export function render(ui: ReactElement, options?: Omit<RenderOptions, "wrapper">) {
  return rawRender(ui, { ...options, wrapper: English });
}

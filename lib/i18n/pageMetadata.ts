import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { APP_DEFAULT_LOCALE, t } from "./dictionaries";
import { localeFromAcceptLanguage, resolveServerLocale } from "./serverLocale";

/**
 * Tab title of a route, in the browser's language: the `bb-locale` cookie, then
 * `Accept-Language`, then the product default, followed by the app name. It is
 * `absolute` because a title template does not reach nested segments. No session
 * or database read, so it costs nothing per page.
 */
export async function pageMetadata(key: string): Promise<Metadata> {
  const locale =
    resolveServerLocale({ cookieLocale: (await cookies()).get("bb-locale")?.value }) ??
    localeFromAcceptLanguage((await headers()).get("accept-language")) ??
    APP_DEFAULT_LOCALE;
  return { title: { absolute: `${t(locale, key)} · Bloodbowl Teams` } };
}

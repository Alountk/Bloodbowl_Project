import { auth } from "@/auth";
import { isAuthEnabled } from "@/lib/auth-mode";
import { HomeDashboard } from "@/features/dashboard/HomeDashboard";
import { Landing } from "@/features/landing/Landing";
import { HomeHud } from "@/features/home-hud/HomeHud";
import { PublicHome } from "@/features/home-hud/PublicHome";
import { cookies } from "next/headers";
import { UI_FLAG_COOKIE } from "@/lib/ui-flag/flag";
import { resolveUiView } from "@/lib/ui-flag/view";

/**
 * Home route. In auth mode the page is the public Landing for anonymous
 * visitors (the proxy gate now allows "/") and the classic Dashboard for
 * logged-in users. In local/anonymous mode (no sessions) it is always the
 * dashboard backed by the LocalStorage store.
 */
export default async function HomePage() {
  const authEnabled = isAuthEnabled();

  if (authEnabled) {
    const session = await auth();
    // Redesign preview: chosen per browser with the "Vista" switch.
    const hud = resolveUiView((await cookies()).get(UI_FLAG_COOKIE)?.value) === "hud";
    if (!session?.user) {
      return hud ? <PublicHome /> : <Landing />;
    }
    const user = session.user;
    if (hud) {
      return <HomeHud />;
    }
    return <HomeDashboard authenticated userName={user.name ?? user.email ?? null} />;
  }

  return <HomeDashboard authenticated={false} userName={null} />;
}

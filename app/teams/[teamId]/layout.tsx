import { pageMetadata } from "@/lib/i18n/pageMetadata";

export const generateMetadata = () => pageMetadata("title.team");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

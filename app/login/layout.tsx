import { pageMetadata } from "@/lib/i18n/pageMetadata";

export const generateMetadata = () => pageMetadata("title.login");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

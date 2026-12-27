import { pageMetadata } from "@/lib/i18n/pageMetadata";

export const generateMetadata = () => pageMetadata("title.leagues");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

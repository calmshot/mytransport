import TransitExplorer from "@/components/TransitExplorer";
import { LanguageProvider } from "@/components/LanguageProvider";

export default function Home() {
  return (
    <LanguageProvider>
      <TransitExplorer />
    </LanguageProvider>
  );
}

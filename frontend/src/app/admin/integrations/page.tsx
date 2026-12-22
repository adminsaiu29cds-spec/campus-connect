import type { Metadata } from "next";
import { IntegrationsScreen } from "@/components/features/integrations";

export const metadata: Metadata = { title: "Imports and integrations" };
export default function Page() {
  return <IntegrationsScreen />;
}

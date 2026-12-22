import type { Metadata } from "next";
import { SectionsScreen } from "@/components/features/sections";

export const metadata: Metadata = { title: "Sections" };
export default function Page() {
  return <SectionsScreen />;
}

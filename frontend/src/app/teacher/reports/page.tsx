import type { Metadata } from "next";
import { ReportsScreen } from "@/components/features/reports";

export const metadata: Metadata = { title: "Reports" };
export default function Page() {
  return <ReportsScreen />;
}

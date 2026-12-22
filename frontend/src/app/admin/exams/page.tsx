import type { Metadata } from "next";
import { ExamsScreen } from "@/components/features/exams";

export const metadata: Metadata = { title: "Exams" };
export default function Page() {
  return <ExamsScreen />;
}

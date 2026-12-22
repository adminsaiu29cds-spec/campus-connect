import type { Metadata } from "next";
import { MarksScreen } from "@/components/features/marks";

export const metadata: Metadata = { title: "Marks" };
export default function Page() {
  return <MarksScreen base="/coordinator" />;
}

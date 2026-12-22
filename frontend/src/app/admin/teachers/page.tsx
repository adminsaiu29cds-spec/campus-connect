import type { Metadata } from "next";
import { TeachersScreen } from "@/components/features/staff";

export const metadata: Metadata = { title: "Teachers" };
export default function Page() {
  return <TeachersScreen />;
}

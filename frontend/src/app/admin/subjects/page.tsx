import type { Metadata } from "next";
import { SubjectsScreen } from "@/components/features/subjects";

export const metadata: Metadata = { title: "Subjects and groups" };
export default function Page() {
  return <SubjectsScreen />;
}

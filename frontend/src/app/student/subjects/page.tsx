import type { Metadata } from "next";
import { StudentSubjects } from "@/components/features/subjects";

export const metadata: Metadata = { title: "Subjects" };
export default function Page() {
  return <StudentSubjects />;
}

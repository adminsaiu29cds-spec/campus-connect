import type { Metadata } from "next";
import { StudentMarks } from "@/components/features/marks";

export const metadata: Metadata = { title: "Marks" };
export default function Page() {
  return <StudentMarks />;
}

import type { Metadata } from "next";
import { StudentsScreen } from "@/components/features/students";

export const metadata: Metadata = { title: "Students" };
export default function Page() {
  return <StudentsScreen base="/coordinator" />;
}

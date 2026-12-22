import type { Metadata } from "next";
import { StudentProfile } from "@/components/features/students";

export const metadata: Metadata = { title: "Student profile" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <StudentProfile id={(await params).id} base="/coordinator" />;
}

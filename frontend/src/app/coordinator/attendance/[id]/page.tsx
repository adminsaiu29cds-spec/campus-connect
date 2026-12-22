import type { Metadata } from "next";
import { SessionScreen } from "@/components/features/attendance";

export const metadata: Metadata = { title: "Attendance session" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <SessionScreen id={(await params).id} base="/coordinator" />;
}

import type { Metadata } from "next";
import { SessionsScreen } from "@/components/features/attendance";

export const metadata: Metadata = { title: "Attendance" };
export default function Page() {
  return <SessionsScreen base="/coordinator" />;
}

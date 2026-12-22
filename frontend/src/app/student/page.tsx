import type { Metadata } from "next";
import { StudentDashboard } from "@/components/features/dashboards";

export const metadata: Metadata = { title: "Dashboard" };
export default function Page() {
  return <StudentDashboard />;
}

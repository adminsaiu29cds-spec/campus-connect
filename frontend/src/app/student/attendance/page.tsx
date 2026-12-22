import type { Metadata } from "next";
import { StudentAttendance } from "@/components/features/attendance";

export const metadata: Metadata = { title: "Attendance" };
export default function Page() {
  return <StudentAttendance />;
}

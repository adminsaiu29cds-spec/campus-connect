import type { Metadata } from "next";
import { CoordinatorTimetable } from "@/components/features/timetable";

export const metadata: Metadata = { title: "Timetable" };
export default function Page() {
  return <CoordinatorTimetable />;
}

import type { Metadata } from "next";
import { MyTimetable } from "@/components/features/timetable";

export const metadata: Metadata = { title: "Timetable" };
export default function Page() {
  return <MyTimetable />;
}

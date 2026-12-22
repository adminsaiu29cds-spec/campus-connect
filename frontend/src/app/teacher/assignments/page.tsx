import type { Metadata } from "next";
import { AssignmentsScreen } from "@/components/features/assignments";

export const metadata: Metadata = { title: "Assignments" };
export default function Page() {
  return <AssignmentsScreen />;
}

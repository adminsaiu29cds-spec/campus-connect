import type { Metadata } from "next";
import { CoordinatorsScreen } from "@/components/features/staff";

export const metadata: Metadata = { title: "Coordinators" };
export default function Page() {
  return <CoordinatorsScreen />;
}

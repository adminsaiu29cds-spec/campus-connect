import type { Metadata } from "next";
import { StudentProfileScreen } from "@/components/features/profile";

export const metadata: Metadata = { title: "My profile" };
export default function Page() {
  return <StudentProfileScreen />;
}

import type { Metadata } from "next";
import { ServicesScreen } from "@/components/features/services";

export const metadata: Metadata = { title: "Student services" };
export default function Page() {
  return <ServicesScreen />;
}

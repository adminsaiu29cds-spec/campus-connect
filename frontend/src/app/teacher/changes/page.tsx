import type { Metadata } from "next";
import { ChangesScreen } from "@/components/features/changes";

export const metadata: Metadata = { title: "Class changes" };
export default function Page() {
  return <ChangesScreen />;
}

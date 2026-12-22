import type { Metadata } from "next";
import { MyGroups } from "@/components/features/subjects";

export const metadata: Metadata = { title: "My groups" };
export default function Page() {
  return <MyGroups />;
}

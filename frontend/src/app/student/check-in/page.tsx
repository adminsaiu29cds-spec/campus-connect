import type { Metadata } from "next";
import { CheckIn } from "@/components/features/check-in";

export const metadata: Metadata = { title: "Check in" };
export default function Page() {
  return <CheckIn />;
}

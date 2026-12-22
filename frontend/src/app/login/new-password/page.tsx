import type { Metadata } from "next";
import { NewPassword } from "@/components/features/auth";

export const metadata: Metadata = { title: "New password" };
export default function Page() {
  return <NewPassword />;
}

import type { Metadata } from "next";
import { ResetPassword } from "@/components/features/auth";

export const metadata: Metadata = { title: "Reset password" };
export default function Page() {
  return <ResetPassword />;
}

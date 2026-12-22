import type { Metadata } from "next";
import { Login } from "@/components/features/auth";

export const metadata: Metadata = { title: "Sign in" };
export default function Page() {
  return <Login />;
}

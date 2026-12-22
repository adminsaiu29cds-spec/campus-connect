import type { Metadata } from "next";
import { AccountScreen } from "@/components/features/account";

export const metadata: Metadata = { title: "Account and security" };
export default function Page() {
  return <AccountScreen />;
}

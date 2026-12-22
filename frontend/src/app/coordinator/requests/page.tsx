import type { Metadata } from "next";
import { RequestsScreen } from "@/components/features/requests";

export const metadata: Metadata = { title: "Requests" };
export default function Page() {
  return <RequestsScreen base="/coordinator" />;
}

import type { Metadata } from "next";
import { GroupScreen } from "@/components/features/subjects";

export const metadata: Metadata = { title: "Group" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <GroupScreen id={(await params).id} base="/teacher" />;
}

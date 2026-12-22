import type { Metadata } from "next";
import { AnnouncementsScreen } from "@/components/features/announcements";

export const metadata: Metadata = { title: "Announcements" };
export default function Page() {
  return <AnnouncementsScreen />;
}

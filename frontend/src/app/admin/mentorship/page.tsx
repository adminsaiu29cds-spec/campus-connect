import type { Metadata } from "next";
import { MentorshipAdmin } from "@/components/features/mentorship";

export const metadata: Metadata = { title: "Mentorship" };
export default function Page() {
  return <MentorshipAdmin />;
}

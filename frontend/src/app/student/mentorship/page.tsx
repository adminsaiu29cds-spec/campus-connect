import type { Metadata } from "next";
import { MentorshipScreen } from "@/components/features/mentorship";

export const metadata: Metadata = { title: "Mentorship" };
export default function Page() {
  return <MentorshipScreen />;
}

import { FeedbackResults } from "@/components/features/teacher-feedback";
export const metadata = { title: "Feedback results" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <FeedbackResults id={(await params).id} />; }

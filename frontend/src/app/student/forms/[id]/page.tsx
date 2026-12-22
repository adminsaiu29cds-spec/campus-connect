import { FormPage } from "@/components/features/forms";
export const metadata = { title: "Form" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <FormPage id={(await params).id} />; }

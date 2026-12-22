import type { ReactNode } from "react";
import { CampusPicture } from "@/components/campus";
import { Brand, ThemeButton } from "./Shell";

export function AuthFrame({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return <main className="relative flex min-h-dvh flex-col overflow-hidden">
    <div className="relative flex items-center justify-between px-5 py-5 sm:px-10"><Brand /><ThemeButton /></div>
    <div className="relative mx-auto grid w-full max-w-6xl flex-1 items-center gap-10 px-4 pb-16 lg:grid-cols-[1.15fr_1fr]"><CampusPicture className="hidden lg:block" /><div className="card float mx-auto w-full max-w-md p-6 sm:p-8"><h1 className="text-2xl font-extrabold tracking-tight">{title}</h1>{about && <p className="mt-1 text-ink-2">{about}</p>}<div className="mt-6">{children}</div></div></div></main>;
}

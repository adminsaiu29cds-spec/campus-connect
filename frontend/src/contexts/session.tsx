"use client";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { Problem } from "@/components/ui";
import { useApi } from "@/hooks/useApi";

export type RoleName = "ADMIN" | "COORDINATOR" | "TEACHER" | "STUDENT";
export interface Me { id: string; name: string; email: string | null; roles: RoleName[]; permissions: string[]; studentId: string | null; teacherId: string | null; unread: number; mustChangePassword: boolean; emailNotifications: boolean; emailAvailable: boolean; student: { prn: string; homeSection: { number: number; name: string } | null } | null; sections: { id: string; number: number; name: string }[] }
const C = createContext<{ me: Me; can: (p: string) => boolean; reload: () => void }>(null!);
export const useSession = () => useContext(C);
export const HOME: Record<RoleName, string> = { ADMIN: "/admin", COORDINATOR: "/coordinator", TEACHER: "/teacher", STUDENT: "/student" };
export const homeOf = (roles: RoleName[]) => HOME[(["ADMIN", "COORDINATOR", "TEACHER", "STUDENT"] as const).find((r) => roles.includes(r)) ?? "STUDENT"];

export function SessionProvider({ children }: { children: ReactNode }) {
  const q = useApi<Me>("/auth/me", 60_000);
  // Something new arrived: bring whatever is on screen up to date too.
  const unread = q.data?.unread ?? 0, before = useRef(unread);
  useEffect(() => { if (unread > before.current) dispatchEvent(new Event("refresh-data")); before.current = unread; }, [unread]);
  if (!q.data) return q.error && q.error.code !== "SIGNED_OUT" ? <main className="grid min-h-dvh place-items-center"><Problem error={q.error} retry={q.reload} /></main> : <main className="grid min-h-dvh place-items-center" role="status" aria-label="Loading"><span className="size-10 animate-spin rounded-full border-4 border-brand-soft border-t-brand" /></main>;
  return <C.Provider value={{ me: q.data, can: (p) => q.data!.permissions.includes(p), reload: q.reload }}>{children}</C.Provider>;
}

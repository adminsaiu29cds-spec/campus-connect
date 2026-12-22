"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { homeOf, type Me } from "@/contexts/session";
import { get } from "@/services/api";

/** The address used in emails. It opens the announcements page of whoever is signed in. */
export default function Announcements() {
  const router = useRouter();
  useEffect(() => { get<Me>("/auth/me").then((m) => router.replace(`${homeOf(m.roles)}/announcements`)).catch(() => router.replace("/login?next=/announcements")); }, [router]);
  return null;
}

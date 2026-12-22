"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect } from "react";
import { homeOf, type Me } from "@/contexts/session";
import { get } from "@/services/api";

/** The address in emails and notifications. It opens the form for whoever is signed in. */
export default function FormLink() {
  const router = useRouter(), { id } = useParams<{ id: string }>();
  useEffect(() => { get<Me>("/auth/me").then((m) => router.replace(`${homeOf(m.roles)}/forms/${id}`)).catch(() => router.replace(`/login?next=/forms/${id}`)); }, [router, id]);
  return null;
}

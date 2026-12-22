"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Problem } from "@/components/ui";
import { homeOf, type Me } from "@/contexts/session";
import { get, type ApiError } from "@/services/api";

/** Sends each person to the dashboard for their role. */
export default function Start() {
  const router = useRouter(), [error, setError] = useState<ApiError | null>(null);
  const go = () => { setError(null); get<Me>("/auth/me").then((m) => router.replace(m.mustChangePassword ? "/login/new-password" : homeOf(m.roles))).catch((e: ApiError) => (e.code === "SIGNED_OUT" ? router.replace("/login") : setError(e))); };
  useEffect(go, []); // eslint-disable-line
  return <main className="grid min-h-dvh place-items-center">{error && <Problem error={error} retry={go} />}</main>;
}

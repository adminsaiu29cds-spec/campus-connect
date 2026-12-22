"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, get } from "@/services/api";

/** Loads a path, keeps the last good data on screen while refreshing, and can poll. Pass null to wait. */
export function useApi<T = any>(path: string | null, everyMs?: number) {
  const [state, set] = useState<{ data?: T; error?: ApiError; loading: boolean; path: string | null }>({ loading: !!path, path });
  const seq = useRef(0), at = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current; at.current = Date.now();
    set((s) => ({ ...s, loading: true, ...(s.path === path ? {} : { data: undefined, error: undefined, path }) }));
    try { const data = await get<T>(path); if (n === seq.current) set({ data, loading: false, path }); } catch (e) { if (n === seq.current) set((s) => ({ ...s, error: e as ApiError, loading: false })); }
  }, [path]);
  useEffect(() => { void reload(); return () => { seq.current++; }; }, [reload]);
  useEffect(() => { if (!everyMs || !path) return; const t = setInterval(() => { if (!document.hidden) void reload(); }, everyMs); return () => clearInterval(t); }, [everyMs, path, reload]);
  // Up to date again when a connection returns, when something new arrives, and when someone comes back to the page.
  useEffect(() => {
    const f = () => void reload(), back = () => { if (!document.hidden && Date.now() - at.current > 15_000) f(); };
    addEventListener("online", f); addEventListener("refresh-data", f); document.addEventListener("visibilitychange", back); return () => { removeEventListener("online", f); removeEventListener("refresh-data", f); document.removeEventListener("visibilitychange", back); };
  }, [reload]);
  return { ...state, reload };
}

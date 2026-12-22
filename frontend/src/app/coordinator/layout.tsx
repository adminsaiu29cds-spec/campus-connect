import type { ReactNode } from "react";
import { Shell } from "@/layouts/Shell";

export default function Layout({ children }: { children: ReactNode }) {
  return <Shell role="COORDINATOR">{children}</Shell>;
}

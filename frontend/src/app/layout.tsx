import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { StartWorker } from "@/components/phone";
import { FeedbackProvider } from "@/contexts/feedback";
import "@/styles/globals.css";

export const metadata: Metadata = { title: { default: "Campus Connect", template: "%s | Campus Connect" }, description: "Academic management for students, teachers and coordinators.", icons: { icon: "/icons/icon.svg", apple: "/icons/apple-touch-icon.png" }, appleWebApp: { title: "Campus Connect" } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: [{ media: "(prefers-color-scheme: light)", color: "#fbfaff" }, { media: "(prefers-color-scheme: dark)", color: "#100d1d" }] };
// Runs before the first paint, so a dark-mode user never sees a white flash.
const theme = `try{var t=localStorage.getItem("theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}`;

// A browser offers to install only once, often before the page is ready, so the offer is kept for the Install button.
const offer = `addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__install=e;dispatchEvent(new Event("install-changed"))});addEventListener("appinstalled",function(){window.__install=null;dispatchEvent(new Event("install-changed"))})`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: theme + ";" + offer }} /></head><body><FeedbackProvider><StartWorker />{children}</FeedbackProvider></body></html>;
}

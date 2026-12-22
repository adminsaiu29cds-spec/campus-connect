import type { MetadataRoute } from "next";
/** Lets a phone add Campus Connect to its Home Screen and open it like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return { name: "Campus Connect", short_name: "Campus", description: "Timetable, attendance, marks and announcements.", start_url: "/", scope: "/", display: "standalone", background_color: "#fbfaff", theme_color: "#6d28d9", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" }, { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }] };
}

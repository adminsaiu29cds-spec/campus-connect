import { join } from "node:path";
import type { NextConfig } from "next";

const api = process.env.API_URL ?? "http://localhost:4000", dev = process.env.NODE_ENV !== "production";
const csp = ["default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'", `connect-src 'self'${dev ? " ws:" : ""}`, "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'"].join("; ");

export default {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  poweredByHeader: false,
  agentRules: false,
  turbopack: { root: join(import.meta.dirname, "..") },
  // The browser only ever talks to one address, so the sign-in cookie stays first-party.
  rewrites: async () => [{ source: "/api/:path*", destination: `${api}/api/:path*` }],
  headers: async () => [{ source: "/:path*", headers: [
    { key: "Content-Security-Policy", value: csp }, { key: "X-Content-Type-Options", value: "nosniff" }, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self)" }, ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
  ] }, { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] }],
} satisfies NextConfig;

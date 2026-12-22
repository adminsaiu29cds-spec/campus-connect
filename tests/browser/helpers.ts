/// <reference lib="dom" />
import { expect, test as base, type Page } from "@playwright/test";
export { expect };
/** The address the test servers listen on, away from the real app's 3000 and 4000. */
export const WEB = "http://localhost:3100";
export const PASSWORD = "Correct-Horse-9";
/** Fails a test if the page throws, logs an error or gets a server error, unless the test says it expects one. */
export const test = base.extend<{ quiet: { allow: (r: RegExp) => void } }>({
  quiet: [async ({ page }, use) => {
    const bad: string[] = [], ok: RegExp[] = [];
    page.on("pageerror", (e) => bad.push(`page error: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) bad.push(`console: ${m.text()}`); });
    page.on("response", (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url()}`); });
    await use({ allow: (r) => ok.push(r) });
    expect(bad.filter((b) => !ok.some((r) => r.test(b)))).toEqual([]);
  }, { auto: true }],
});
export async function signIn(page: Page, login: string, password = PASSWORD) {
  await page.context().clearCookies(); await page.goto("/login"); await page.getByLabel("PRN or college email").fill(login); await page.getByLabel("Password", { exact: true }).fill(password); await page.getByRole("button", { name: "Sign in" }).click(); await page.waitForURL((u) => !u.pathname.startsWith("/login") || u.pathname.includes("new-password"));
}
export const dialog = (page: Page) => page.getByRole("dialog");
/** Real error messages. Next.js reads page titles out to screen readers through an alert of its own, which is not an error. */
export const errors = (page: Page) => page.getByRole("alert").and(page.locator(":not(#__next-route-announcer__)")).filter({ hasText: /\S/ });
/** No sideways scrolling: the usual sign of a broken phone layout. */
export const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${page.url()} scrolls sideways`).toBeLessThanOrEqual(1);
export const ADMIN = "admin@test.edu", COORD = "coord1@test.edu", TEACHER = "arjun@test.edu", STUDENT = "TEST101";

import { expect, PASSWORD, signIn, test, WEB } from "./helpers.js";

test("twelve separate browsers sign in at the same moment, each as the right person", async ({ browser }) => {
  test.setTimeout(120_000); const prns = Array.from({ length: 12 }, (_, i) => `TEST${(i % 6) + 1}0${i < 6 ? 6 : 7}`);
  const pages = await Promise.all(prns.map(async () => (await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 } })).newPage()));
  await Promise.all(pages.map((p, i) => signIn(p, prns[i]!))); for (const [i, p] of pages.entries()) await expect(p.getByText(prns[i]!, { exact: true }).first()).toBeVisible(); await Promise.all(pages.map((p) => p.context().close()));
});
test("a dropped connection is explained, and the page recovers by itself when it returns", async ({ page, context }) => {
  await signIn(page, "TEST207"); await page.goto("/student/attendance"); await expect(page.getByText(/Overall/)).toBeVisible(); await context.setOffline(true); await expect(page.getByText("You're offline.", { exact: false })).toBeVisible(); await context.setOffline(false); await expect(page.getByText("You're offline.", { exact: false })).toHaveCount(0); await expect(page.getByText(/Overall/)).toBeVisible();
});
test("wrong passwords on a new device pause that account only, in words a student understands", async ({ browser }) => {
  const a = await (await browser.newContext({ baseURL: WEB })).newPage(); await a.goto("/login"); await a.getByLabel("PRN or college email").fill("TEST408"); for (let i = 0; i < 6; i++) { await a.getByLabel("Password", { exact: true }).fill(`nope-${i}`); const r = a.waitForResponse("**/api/auth/login"); await a.getByRole("button", { name: "Sign in" }).click(); await r; }
  await expect(a.getByText(/Too many wrong passwords for this account/)).toBeVisible(); await a.getByLabel("PRN or college email").fill("TEST409"); await a.getByLabel("Password", { exact: true }).fill(PASSWORD); await a.getByRole("button", { name: "Sign in" }).click(); await a.waitForURL("**/student"); await a.context().close();
});

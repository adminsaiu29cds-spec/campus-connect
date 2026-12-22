import { beforeAll, describe, expect, it } from "vitest";
import { browser, world, type World } from "../world.js";

let w: World;
beforeAll(async () => { w = await world(); const g = (await w.group((await w.subject("CHB", "Chat Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b"]); });

describe("the college assistant", () => {
  for (const login of ["PRN1A", "asha@test.edu", "coord1@test.edu", "admin@test.edu"]) it(`answers every question it offers to ${login}`, async () => {
    const b = await browser(login), { questions } = (await b.get("/chatbot").expect(200)).body as { questions: string[] };
    expect(questions.length).toBeGreaterThan(3);
    for (const q of questions) { const r = await b.post("/chatbot", { message: q }); expect([q, r.status, r.body.error?.message]).toEqual([q, 200, undefined]); expect(r.body.text).toBeTruthy(); }
  });
});

describe("questions typed the way people ask them", () => {
  const ask = async (login: string, message: string) => { const r = await (await browser(login)).post("/chatbot", { message }).expect(200); return `${r.body.text} ${(r.body.items ?? []).join(" | ")}`; };
  it("answers students", async () => {
    expect(await ask("PRN1A", "how many classes can i miss??")).toMatch(/minimum attendance|No attendance/);
    expect(await ask("PRN1A", "where is my next class")).toMatch(/at \d\d:\d\d|no classes/);
    expect(await ask("PRN1A", "is my phone registered")).toContain("No phone is registered yet");
    expect(await ask("PRN1A", "how do I install the app on my phone")).toContain("Install app");
    expect(await ask("PRN1A", "how to scan qr code")).toContain("registered phone");
    expect(await ask("PRN1A", "who is my coordinator")).toContain("Coord One");
    expect(await ask("PRN1A", "any new notices")).toMatch(/announcement|latest/i);
    expect(await ask("PRN1A", "exam dates")).toMatch(/exam/);
    expect(await ask("PRN1A", "status of my leave")).toMatch(/leave|requests/);
    expect(await ask("PRN1A", "blah qwerty")).toContain("not sure what you mean");
  });
  it("answers teachers, and looks up a student they teach", async () => {
    expect(await ask("asha@test.edu", "which phones are waiting for approval")).toContain("No phones are waiting");
    expect(await ask("asha@test.edu", "classes where attendance not taken")).toMatch(/no attendance|Every class/);
    expect(await ask("asha@test.edu", "marks not sent yet")).toMatch(/sent/);
    expect(await ask("asha@test.edu", "attendance of s1a@test.edu")).toContain("Student 1a");
    expect(await ask("asha@test.edu", "attendance of s3a@test.edu")).toContain("can't find a student"); // not in her groups
    expect(await ask("asha@test.edu", "how do I send marks")).toContain("Send to students");
  });
  it("answers Admin", async () => {
    expect(await ask("admin@test.edu", "is everything working")).toMatch(/Mail: /);
    expect(await ask("admin@test.edu", "teachers with no login")).toMatch(/can't sign in|Every active teacher/);
    expect(await ask("admin@test.edu", "how do i set up email")).toContain("app password");
  });
});

describe("how-to answers for the newer pages", () => {
  it("points each person to the right page", async () => {
    const link = async (login: string, q: string) => (await (await browser(login)).post("/chatbot", { message: q })).body.link?.href;
    expect(await link("PRN1A", "how do I give feedback on my teachers")).toBe("/student/feedback");
    expect(await link("PRN1A", "how do I apply for medical leave")).toBe("/student/services");
    expect(await link("admin@test.edu", "how do I start teacher feedback")).toBe("/admin/feedback");
    expect(await link("asha@test.edu", "where can I see my feedback")).toBe("/teacher/feedback");
    expect(await link("asha@test.edu", "how do I message students")).toBe("/teacher/messages");
    expect(await link("coord1@test.edu", "where is the subject dashboard")).toBe("/coordinator/by-subject");
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { usePublicDownload } from "../../integrations/google-sheets/client.js";
import { toXlsx } from "../../backend/src/utils/spreadsheet.js";
import { world, type World } from "../world.js";

let w: World, file: Buffer;
const OPEN = "1PublicSheetAAAAAAAAAAAAAAAAAAAAAAAA", SHUT = "1PrivateSheetBBBBBBBBBBBBBBBBBBBBBBBB", link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;
beforeAll(async () => {
  w = await world(); file = await toXlsx({ title: "MasterList", columns: ["ID", "Name", "Email", "Theory Section"], rows: [["250200901", "New Student One", "new1@test.edu", "Section 1"], ["250200902", "New Student Two", "new2@test.edu", "Section 2"]] });
  // A stand-in for Google: one sheet is shared with "Anyone with the link", the other answers with a sign-in page.
  usePublicDownload(async (url) => url.includes(OPEN) ? new Response(new Uint8Array(file), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": "attachment; filename=\"College.xlsx\"; filename*=UTF-8''College%20list%202026.xlsx" } }) : new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }));
});
afterAll(() => usePublicDownload(async () => { throw new Error("no internet in tests"); }));

describe("a Google Sheet link without connecting Google", () => {
  it("opens a sheet shared with anyone who has the link", async () => {
    const r = (await w.admin.post("/imports/link", { kind: "STUDENTS", link: link(OPEN) }).expect(201)).body;
    expect(r.fileName).toBe("College list 2026"); expect(r.columns).toEqual(expect.arrayContaining(["ID", "Name", "Email"])); expect(r.rowCount).toBe(2);
  });
  it("says what to do with a private sheet", async () => {
    expect((await w.admin.post("/imports/link", { kind: "STUDENTS", link: link(SHUT) })).body.error.message).toContain("Anyone with the link");
  });
});

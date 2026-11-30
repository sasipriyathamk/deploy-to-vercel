import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { writeAuth } from "@/lib/write-auth";
import { addFile, createNote, deleteNote, exportNotes, getFile, listNotes, noteCounts, sniffImage, updateNote } from "@/lib/notes";

const W = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
const req = (h: Record<string, string> = {}) => new Request("https://x/api/notes", { method: "POST", headers: h });

describe("write passcode gate", () => {
  it("fails closed when unset, rejects wrong, accepts right", () => {
    const old = process.env.KEEL_WRITE_PASSCODE;
    delete process.env.KEEL_WRITE_PASSCODE;
    expect(writeAuth(req({ "x-keel-passcode": "abc" }))).toBe("unconfigured");
    process.env.KEEL_WRITE_PASSCODE = "s3cret";
    expect(writeAuth(req())).toBe("missing");
    expect(writeAuth(req({ "x-keel-passcode": "nope" }))).toBe("missing");
    expect(writeAuth(req({ "x-keel-passcode": "s3cret" }))).toBe("ok");
    if (old === undefined) delete process.env.KEEL_WRITE_PASSCODE; else process.env.KEEL_WRITE_PASSCODE = old;
  });
});

describe("notes CRUD + screenshots (pglite)", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  beforeAll(async () => { await applyMigrations(db); });
  afterAll(async () => { await client.close(); });
  it("create, verify, count, image round-trip, export, delete cascades", async () => {
    const n = await createNote(db, { type: "wallet", id: W, body: "bundles its own launches", tag: "scam", topic: "wallet behaviour" });
    await updateNote(db, n.id, { verified: true });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
    expect(sniffImage(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull();
    await expect(addFile(db, n.id, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).rejects.toThrow(/PNG/);
    const f = await addFile(db, n.id, png);
    expect(Array.from((await getFile(db, f.id))!.data)).toEqual(Array.from(png));
    const [one] = await listNotes(db, "wallet", W);
    expect(one).toMatchObject({ verified: true, tag: "scam", topic: "wallet behaviour" });
    expect(one!.files).toHaveLength(1);
    expect(noteCounts(db, "wallet", [W]).then((m) => m.get(W))).resolves.toMatchObject({ n: 1, verified: 1, lastVerifiedTag: "scam" });
    const ex = await exportNotes(db, "https://k");
    expect(ex.notes[0]!.images).toEqual([`https://k/api/notes/files/${f.id}`]);
    await expect(createNote(db, { type: "token", id: W, body: "x", topic: "bogus" })).rejects.toThrow(/topic/);
    await deleteNote(db, n.id);
    expect(await getFile(db, f.id)).toBeNull();
  });
});

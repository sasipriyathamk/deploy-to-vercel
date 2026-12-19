import { describe, expect, it } from "vitest";
import { pageWindow } from "@/lib/ui/page-window";
describe("bounded review payloads", () => {
  const rows = Array.from({length:125}, (_, i) => i);
  it("limits rendered rows without changing total and normalizes invalid pages", () => {
    expect(pageWindow(rows, 1)).toMatchObject({page:1,pages:3,total:125});
    expect(pageWindow(rows, 1).rows).toHaveLength(50);
    expect(pageWindow(rows, 999).rows).toEqual(rows.slice(100));
    expect(pageWindow(rows, "bad").page).toBe(1);
    expect(pageWindow([], 7)).toEqual({page:1,pages:1,total:0,rows:[]});
  });
});

import { describe, expect, it } from "vitest";
import { csvRecords, toCsv } from "./database-csv";

describe("database CSV", () => {
  it("quotes fields that need it and reads them back", () => {
    const text = toCsv(["名前", "メモ"], [["設計", 'a, "b"\n次']]);
    expect(text).toBe('名前,メモ\r\n設計,"a, ""b""\n次"');
    expect(csvRecords(text, new Set(["名前", "メモ"]))).toEqual([{ 名前: "設計", メモ: 'a, "b"\n次' }]);
  });

  it("keeps only known columns and skips blank lines and empty cells", () => {
    expect(csvRecords("名前,不明,数\n\n実装,x,\n確認,y,3\n", new Set(["名前", "数"]))).toEqual([{ 名前: "実装" }, { 名前: "確認", 数: "3" }]);
  });
});

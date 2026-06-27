import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CsvTable, type CsvRecord } from "./csv-table";

interface TestRow extends CsvRecord {
  id: string;
  content: string;
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("CsvTable", () => {
  it("round-trips multiline content and commas", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "mindbranch-csv-"));
    tempDirs.push(directory);
    const file = path.join(directory, "messages.csv");
    const table = new CsvTable<TestRow>(file, ["id", "content"]);

    await table.mutate((rows) => {
      rows.push({ id: "1", content: "第一行,包含逗号\n第二行 \"引用\"" });
    });

    expect(await table.all()).toEqual([
      { id: "1", content: "第一行,包含逗号\n第二行 \"引用\"" },
    ]);
    const callerCopy = await table.all();
    callerCopy[0].content = "mutated outside the table";
    expect((await table.all())[0].content).not.toBe("mutated outside the table");
    expect(await readFile(file, "utf8")).toContain('"第一行,包含逗号');
  });

  it("serializes writes from multiple table instances without losing rows", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "mindbranch-csv-lock-"));
    tempDirs.push(directory);
    const file = path.join(directory, "annotation_jobs.csv");
    const first = new CsvTable<TestRow>(file, ["id", "content"]);
    const second = new CsvTable<TestRow>(file, ["id", "content"]);

    await Promise.all(Array.from({ length: 16 }, (_, index) => {
      const table = index % 2 ? first : second;
      return table.mutate((rows) => { rows.push({ id: String(index), content: `job-${index}` }); });
    }));

    const rows = await first.all();
    expect(rows).toHaveLength(16);
    expect(new Set(rows.map((row) => row.id)).size).toBe(16);
  });
});

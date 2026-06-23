import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import lockfile from "proper-lockfile";

export type CsvRecord = Record<string, string>;

export class CsvTable<T extends CsvRecord> {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly columns: readonly (keyof T & string)[],
  ) {}

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const output = stringify([], {
      header: true,
      columns: [...this.columns],
      record_delimiter: "windows",
    });
    try {
      await writeFile(this.filePath, output, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }

  async all(): Promise<T[]> {
    await this.initialize();
    const raw = await readFile(this.filePath, "utf8");
    if (!raw.trim()) return [];
    return parse(raw, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
      relax_column_count: false,
    }) as T[];
  }

  async mutate(mutator: (rows: T[]) => T[] | void): Promise<void> {
    const operation = this.queue.then(async () => {
      await this.initialize();
      const release = await lockfile.lock(this.filePath, {
        realpath: false,
        stale: 10_000,
        retries: { retries: 12, factor: 1.4, minTimeout: 20, maxTimeout: 300 },
      });
      try {
        const raw = await readFile(this.filePath, "utf8");
        const rows = raw.trim() ? parse(raw, {
          columns: true,
          bom: true,
          skip_empty_lines: true,
          relax_column_count: false,
        }) as T[] : [];
        const result = mutator(rows);
        await this.writeRows(Array.isArray(result) ? result : rows);
      } finally {
        await release();
      }
    });
    this.queue = operation.catch(() => undefined);
    await operation;
  }

  private async writeRows(rows: T[]): Promise<void> {
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const backupPath = `${this.filePath}.bak`;
    const output = stringify(rows, {
      header: true,
      columns: [...this.columns],
      record_delimiter: "windows",
      quoted_match: /[\r\n,"]/,
    });

    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      await copyFile(this.filePath, backupPath);
    } catch {
      // The first write has no source file to back up.
    }
    await writeFile(tempPath, output, "utf8");
    let lastError: unknown;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await rename(tempPath, this.filePath);
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (!code || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    try {
      await copyFile(tempPath, this.filePath);
      await rm(tempPath, { force: true });
    } catch {
      throw lastError;
    }
  }
}

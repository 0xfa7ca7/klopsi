import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageTabularInput, type QueryResult } from "@klopsi/data-engine";
import { ContentCache, DerivedArtifactCache } from "@klopsi/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QUERY_STAGE_VERSION, QueryDatabaseCache } from "../src/query-database-cache.js";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "klopsi-core-query-text-"));
});

afterEach(async () => rm(directory, { recursive: true, force: true }));

function setup() {
  const derived = new DerivedArtifactCache(new ContentCache(join(directory, "cache")), {
    enabled: true,
    maxBytes: 100_000_000,
    ttlMs: 30 * 86_400_000,
  });
  let stages = 0;
  const seen: string[] = [];
  const coordinator = new QueryDatabaseCache({
    derived,
    runner: {
      executePrepared: async (options: { readonly sql: string }): Promise<QueryResult> => ({
        columns: [],
        rows: [],
        returnedCount: 0,
        truncated: false,
        sql: options.sql,
      }),
    } as never,
    stage: async (options) => {
      stages += 1;
      const stage = await stageTabularInput(options);
      seen.push(stage.columns.map((column) => column.name).join("+"));
      return stage;
    },
  });
  return { coordinator, derived, stageCount: () => stages, seen };
}

describe("QueryDatabaseCache delimited text identity", () => {
  it("keys the stage by detected encoding and delimiter and reports them on hits", async () => {
    // "id;mesto\n1;Žiri\n" in Windows-1250.
    const input = join(directory, "legacy.csv");
    await writeFile(
      input,
      Buffer.concat([Buffer.from("id;mesto\n1;"), Buffer.from([0x8e]), Buffer.from("iri\n")]),
    );
    const { coordinator, derived, stageCount } = setup();

    const first = await coordinator.execute(input, { sql: "SELECT * FROM data" });
    const second = await coordinator.execute(input, { sql: "SELECT * FROM data" });

    expect(first.cache.status).toBe("miss");
    expect(second.cache.status).toBe("hit");
    expect(stageCount()).toBe(1);
    for (const execution of [first, second]) {
      expect(execution.text).toEqual({
        encoding: "windows-1250",
        encodingSource: "fallback",
        delimiter: ";",
        delimiterSource: "content",
      });
      expect(execution.warnings).toEqual([
        expect.objectContaining({ code: "TEXT_ENCODING_ASSUMED" }),
      ]);
    }
    await expect(derived.list()).resolves.toEqual([
      expect.objectContaining({
        format: "csv",
        stagingVersion: `${QUERY_STAGE_VERSION}:text:windows-1250:semicolon`,
      }),
    ]);
  });

  it("never serves a stage built under another interpretation", async () => {
    const input = join(directory, "ambiguous.csv");
    await writeFile(input, "a;b,c\n1;2,3\n4;5,6\n");
    const { coordinator, derived, stageCount, seen } = setup();
    const sql = "SELECT * FROM data";

    const semicolon = await coordinator.execute(input, { sql, delimiter: ";" });
    const comma = await coordinator.execute(input, { sql, delimiter: "," });
    const latin = await coordinator.execute(input, { sql, delimiter: ",", encoding: "iso-8859-2" });
    const again = await coordinator.execute(input, { sql, delimiter: ";" });

    expect([semicolon, comma, latin, again].map((execution) => execution.cache.status)).toEqual([
      "miss",
      "miss",
      "miss",
      "hit",
    ]);
    expect(stageCount()).toBe(3);
    expect(seen).toEqual(["a+b,c", "a;b+c", "a;b+c"]);
    expect(comma.text).toMatchObject({ delimiter: ",", delimiterSource: "override" });
    expect((await derived.list()).map((entry) => entry.stagingVersion).sort()).toEqual([
      `${QUERY_STAGE_VERSION}:text:iso-8859-2:comma`,
      `${QUERY_STAGE_VERSION}:text:utf-8:comma`,
      `${QUERY_STAGE_VERSION}:text:utf-8:semicolon`,
    ]);
  });
});

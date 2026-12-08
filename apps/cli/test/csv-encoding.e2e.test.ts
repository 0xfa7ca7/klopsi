import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zipSync } from "fflate";

const CP1250: Readonly<Record<string, number>> = {
  č: 0xe8,
  š: 0x9a,
  ž: 0x9e,
  Č: 0xc8,
  Š: 0x8a,
  Ž: 0x8e,
};

/** Encodes the Slovenian subset of Windows-1250 without any platform codec. */
function cp1250(text: string): Buffer {
  return Buffer.from([...text].map((character) => CP1250[character] ?? character.charCodeAt(0)));
}

const ROWS =
  'id;obcina;opis;znesek\r\n1;Škofja Loka;"čšž; ČŠŽ";558,01\r\n2;Žalec;Črnomelj;95830,46\r\n';
const EXPECTED = [
  { id: "1", obcina: "Škofja Loka", opis: "čšž; ČŠŽ", znesek: "558,01" },
  { id: "2", obcina: "Žalec", opis: "Črnomelj", znesek: "95830,46" },
];
const DETECTED = {
  encoding: "windows-1250",
  encodingSource: "fallback",
  delimiter: ";",
  delimiterSource: "content",
};

let home: string;
let baseUrl: string;
let server: ReturnType<typeof createServer>;
let legacy: string;
let utf8: string;
let bom: string;
let comma: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "klopsi-csv-encoding-e2e-"));
  legacy = join(home, "legacy.csv");
  utf8 = join(home, "utf8.csv");
  bom = join(home, "bom.csv");
  comma = join(home, "comma.csv");
  await writeFile(legacy, cp1250(ROWS));
  await writeFile(utf8, ROWS);
  await writeFile(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(ROWS)]));
  await writeFile(comma, "id,mesto\n1,Ljubljana\n2,Škofja Loka\n");
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/pn.zip") {
      response.writeHead(200, { "content-type": "application/zip" });
      response.end(Buffer.from(zipSync({ "pn.csv": new Uint8Array(cp1250(ROWS)) })));
      return;
    }
    const resource = {
      id: "resource-zip",
      package_id: "dataset-zip",
      name: "Accidents",
      url: `${baseUrl}/pn.zip`,
      format: "ZIP",
      mimetype: "application/zip",
    };
    if (url.pathname === "/resource_show") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ success: true, result: resource }));
      return;
    }
    if (url.pathname === "/package_show") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          success: true,
          result: {
            id: "dataset-zip",
            name: "dataset-zip",
            title: "Dataset",
            notes: "Description",
            metadata_modified: "2026-07-10T12:00:00Z",
            license_id: "cc-by",
            license_title: "CC BY",
            organization: { id: "org", name: "org", title: "Org" },
            tags: [],
            resources: [resource],
          },
        }),
      );
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ success: false, error: { message: "missing fixture" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fixture server failed");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.close();
  await once(server, "close");
  await rm(home, { recursive: true, force: true });
});

async function cli(argv: readonly string[]) {
  const child = spawn(process.execPath, [resolve("apps/cli/dist/main.js"), ...argv], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      KLOPSI_CACHE_DIR: join(home, "cache"),
      KLOPSI_DOWNLOAD_DIR: join(home, "downloads"),
      OPSI_BASE_URL: baseUrl,
      KLOPSI_OFFLINE: "0",
      OPSI_REQUEST_INTERVAL_MS: "0",
      NO_COLOR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  const [exitCode] = (await once(child, "exit")) as [number];
  let json: unknown;
  try {
    json = JSON.parse(stdout) as unknown;
  } catch {
    json = undefined;
  }
  return { exitCode, stdout, stderr, json };
}

const NETWORK = ["--allow-insecure-http", "--allow-private-network"] as const;

describe("CSV encoding and delimiter handling in the CLI", () => {
  it("previews a Windows-1250 semicolon file without flags and explains the detection", async () => {
    await expect(cli(["resource", "preview", legacy, "--json"])).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: EXPECTED,
        meta: {
          format: "csv",
          text: DETECTED,
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
  });

  it("queries a Windows-1250 semicolon file and keeps the detection on cache hits", async () => {
    const argv = ["query", legacy, "--sql", "SELECT obcina, opis FROM data ORDER BY id", "--json"];
    const first = await cli(argv);
    const second = await cli(argv);

    expect(first).toMatchObject({
      exitCode: 0,
      json: {
        data: [
          { obcina: "Škofja Loka", opis: "čšž; ČŠŽ" },
          { obcina: "Žalec", opis: "Črnomelj" },
        ],
        meta: {
          cache: { status: "miss" },
          text: DETECTED,
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
    expect(first.stderr).toContain("warning [TEXT_ENCODING_ASSUMED]");
    expect(second).toMatchObject({
      exitCode: 0,
      json: {
        data: (first.json as { data: unknown }).data,
        meta: { cache: { status: "hit" }, text: DETECTED },
      },
    });
  });

  it.each([
    ["UTF-8", () => utf8, "content"],
    ["UTF-8 with a byte-order mark", () => bom, "bom"],
  ] as const)("queries %s semicolon data silently", async (_label, path, encodingSource) => {
    await expect(
      cli(["query", path(), "--sql", "SELECT id, obcina FROM data ORDER BY id", "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      json: {
        data: [
          { id: "1", obcina: "Škofja Loka" },
          { id: "2", obcina: "Žalec" },
        ],
        meta: { text: { encoding: "utf-8", encodingSource, delimiter: ";" } },
      },
    });
  });

  it("keeps comma-separated UTF-8 input working unchanged", async () => {
    await expect(
      cli(["query", comma, "--sql", "SELECT mesto FROM data ORDER BY id", "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      json: {
        data: [{ mesto: "Ljubljana" }, { mesto: "Škofja Loka" }],
        meta: { text: { encoding: "utf-8", delimiter: ",", delimiterSource: "content" } },
      },
    });
    await expect(cli(["resource", "preview", comma, "--json"])).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: [
          { id: "1", mesto: "Ljubljana" },
          { id: "2", mesto: "Škofja Loka" },
        ],
      },
    });
  });

  it("separates cached stages per --delimiter and --encoding override", async () => {
    const sql = ["--sql", "SELECT * FROM data ORDER BY 1", "--json"];
    const detected = await cli(["query", utf8, ...sql]);
    const overridden = await cli(["query", utf8, "--delimiter", "comma", ...sql]);
    const repeated = await cli(["query", utf8, "--delimiter", "comma", ...sql]);

    expect(detected).toMatchObject({ exitCode: 0, json: { meta: { columns: { length: 4 } } } });
    expect(overridden).toMatchObject({
      exitCode: 0,
      json: {
        meta: {
          cache: { status: "miss" },
          text: { delimiter: ",", delimiterSource: "override" },
        },
      },
    });
    expect((overridden.json as { meta: { columns: string[] } }).meta.columns).not.toHaveLength(4);
    expect(repeated).toMatchObject({ exitCode: 0, json: { meta: { cache: { status: "hit" } } } });
  });

  it("profiles a Windows-1250 semicolon file exactly as query reads it", async () => {
    const first = await cli(["profile", legacy, "--json"]);
    const second = await cli(["profile", legacy, "--json"]);

    expect(first).toMatchObject({
      exitCode: 0,
      json: {
        data: [
          { column: "id", count: 2, min: "1", max: "2" },
          { column: "obcina", count: 2, min: "Škofja Loka", max: "Žalec" },
          { column: "opis", count: 2, min: "Črnomelj", max: "čšž; ČŠŽ" },
          { column: "znesek", count: 2 },
        ],
        meta: {
          columnCount: 4,
          rowCount: 2,
          text: DETECTED,
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
    expect(first.stderr).toContain("warning [TEXT_ENCODING_ASSUMED]");
    expect(second).toMatchObject({
      exitCode: 0,
      json: {
        data: (first.json as { data: unknown }).data,
        meta: { cache: { status: "hit" }, text: DETECTED },
      },
    });
  });

  it("shares one cached stage between profile and query for the same interpretation", async () => {
    const shared = join(home, "shared.csv");
    await writeFile(shared, cp1250(ROWS.replace("Žalec", "Šentjur")));

    await expect(cli(["profile", shared, "--json"])).resolves.toMatchObject({
      exitCode: 0,
      json: { meta: { cache: { status: "miss" }, text: DETECTED } },
    });
    await expect(
      cli(["query", shared, "--sql", "SELECT obcina FROM data ORDER BY id", "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: [{ obcina: "Škofja Loka" }, { obcina: "Šentjur" }],
        meta: { cache: { status: "hit" }, text: DETECTED },
      },
    });
  });

  it("applies --delimiter and --encoding overrides to profile with separate stages", async () => {
    // Distinct bytes, so no stage built by the query tests can be reused here.
    const fresh = join(home, "profile-override.csv");
    await writeFile(fresh, ROWS.replace("Žalec", "Žiri"));
    const detected = await cli(["profile", fresh, "--json"]);
    const overridden = await cli(["profile", fresh, "--delimiter", "comma", "--json"]);
    const repeated = await cli(["profile", fresh, "--delimiter", "comma", "--json"]);

    expect(detected).toMatchObject({
      exitCode: 0,
      stderr: "",
      json: {
        meta: { columnCount: 4, text: { encoding: "utf-8", encodingSource: "content" } },
      },
    });
    expect(overridden).toMatchObject({
      exitCode: 0,
      json: {
        meta: {
          cache: { status: "miss" },
          text: { delimiter: ",", delimiterSource: "override" },
        },
      },
    });
    expect((overridden.json as { meta: { columnCount: number } }).meta.columnCount).not.toBe(4);
    expect(repeated).toMatchObject({ exitCode: 0, json: { meta: { cache: { status: "hit" } } } });

    await expect(
      cli(["profile", legacy, "--encoding", "windows-1250", "--delimiter", "semicolon", "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      json: {
        data: [{ column: "id" }, { column: "obcina", max: "Žalec" }, {}, {}],
        meta: {
          text: {
            encoding: "windows-1250",
            encodingSource: "override",
            delimiter: ";",
            delimiterSource: "override",
          },
        },
      },
    });
    await expect(cli(["profile", legacy, "--encoding", "utf-8", "--json"])).resolves.toMatchObject({
      exitCode: 6,
      json: { error: { code: "TEXT_ENCODING_MISMATCH" } },
    });
    const rejected = await cli(["profile", legacy, "--delimiter", "#", "--json"]);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr + rejected.stdout).toMatch(/semicolon/u);
  });

  it("binds --param and reads --sql-file against a Windows-1250 semicolon file", async () => {
    const sqlFile = join(home, "by-municipality.sql");
    await writeFile(sqlFile, "SELECT id, opis FROM data WHERE obcina = $obcina\n");
    const exported = join(home, "by-municipality.json");

    await expect(
      cli(["query", legacy, "--sql-file", sqlFile, "--param", "obcina=Škofja Loka", "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: [{ id: "1", opis: "čšž; ČŠŽ" }],
        meta: {
          parameters: [{ name: "obcina", type: "varchar", value: "Škofja Loka" }],
          text: DETECTED,
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
    await expect(
      cli([
        "query",
        legacy,
        "--encoding",
        "windows-1250",
        "--delimiter",
        "semicolon",
        "--sql",
        "SELECT obcina FROM data WHERE CAST(id AS BIGINT) >= $min ORDER BY id",
        "--param",
        "min:int=2",
        "--output",
        exported,
        "--json",
      ]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      json: {
        data: [{ obcina: "Žalec" }],
        meta: {
          parameters: [{ name: "min", type: "int" }],
          text: {
            encoding: "windows-1250",
            encodingSource: "override",
            delimiterSource: "override",
          },
        },
      },
    });
    const provenance = JSON.parse(await readFile(`${exported}.provenance.json`, "utf8")) as {
      transformations: { details: Record<string, unknown> }[];
    };
    expect(provenance.transformations[0]?.details).toMatchObject({
      parameters: [{ name: "min", type: "int" }],
      sourceEncoding: "windows-1250",
      sourceEncodingSource: "override",
      sourceDelimiter: ";",
    });
  });

  it("fails with a typed, actionable error instead of an internal error", async () => {
    const wrongEncoding = await cli([
      "query",
      legacy,
      "--encoding",
      "utf-8",
      "--sql",
      "SELECT * FROM data",
      "--json",
    ]);
    expect(wrongEncoding).toMatchObject({
      exitCode: 6,
      json: { error: { code: "TEXT_ENCODING_MISMATCH" } },
    });

    const ragged = join(home, "ragged.csv");
    await writeFile(ragged, "id;b\n1;2\n3;4;5\n6;7\n8;9\n");
    const malformed = await cli(["query", ragged, "--sql", "SELECT * FROM data", "--json"]);
    expect(malformed).toMatchObject({
      exitCode: 6,
      json: { error: { code: "INVALID_TABULAR_DATA", context: { delimiter: ";" } } },
    });
    expect(malformed.stdout).not.toContain("INTERNAL_ERROR");
  });

  it("rejects encodings and delimiters outside the allowlist", async () => {
    const encoding = await cli(["resource", "preview", legacy, "--encoding", "klingon", "--json"]);
    const delimiter = await cli(["resource", "preview", legacy, "--delimiter", "#", "--json"]);

    expect(encoding.exitCode).not.toBe(0);
    expect(encoding.stderr + encoding.stdout).toMatch(/windows-1250/u);
    expect(delimiter.exitCode).not.toBe(0);
    expect(delimiter.stderr + delimiter.stdout).toMatch(/semicolon/u);
  });

  it("validates and converts a Windows-1250 file with recorded provenance", async () => {
    await expect(cli(["validate", legacy, "--json"])).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: {
          valid: true,
          text: DETECTED,
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
    await expect(cli(["validate", legacy, "--encoding", "utf-8", "--json"])).resolves.toMatchObject(
      { exitCode: 6, json: { data: { errors: [{ code: "INVALID_ENCODING" }] } } },
    );

    const output = join(home, "converted.csv");
    await expect(
      cli(["convert", legacy, "--to", "csv", "--output", output, "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      json: { data: { warnings: [{ code: "TEXT_ENCODING_ASSUMED" }] } },
    });
    expect(await readFile(output, "utf8")).toContain("Škofja Loka");
    const provenance = JSON.parse(await readFile(`${output}.provenance.json`, "utf8")) as {
      transformations: { details: Record<string, unknown> }[];
    };
    expect(provenance.transformations[0]?.details).toMatchObject({
      sourceEncoding: "windows-1250",
      sourceDelimiter: ";",
    });

    const exported = join(home, "exported.json");
    await expect(
      cli(["query", legacy, "--sql", "SELECT obcina FROM data", "--output", exported, "--json"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    const queryProvenance = JSON.parse(await readFile(`${exported}.provenance.json`, "utf8")) as {
      transformations: { details: Record<string, unknown> }[];
    };
    expect(queryProvenance.transformations[0]?.details).toMatchObject({
      sourceEncoding: "windows-1250",
      sourceDelimiter: ";",
    });
  });

  it("infers a dataset schema from a Windows-1250 CSV inside a provider ZIP", async () => {
    await expect(
      cli(["dataset", "schema", "dataset-zip", ...NETWORK, "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: {
          format: "csv",
          text: DETECTED,
          fields: [{ name: "id" }, { name: "obcina" }, { name: "opis" }, { name: "znesek" }],
          warnings: [{ code: "TEXT_ENCODING_ASSUMED" }],
        },
      },
    });
    await expect(
      cli([
        "query",
        "opsi:resource:resource-zip",
        "--sql",
        "SELECT count(*)::INTEGER AS n FROM data",
        ...NETWORK,
        "--json",
      ]),
    ).resolves.toMatchObject({ exitCode: 0, json: { data: [{ n: 2 }], meta: { text: DETECTED } } });
    await expect(
      cli(["profile", "opsi:resource:resource-zip", ...NETWORK, "--json"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      json: {
        data: [{ column: "id" }, { column: "obcina", min: "Škofja Loka" }, {}, {}],
        meta: { rowCount: 2, text: DETECTED, warnings: [{ code: "TEXT_ENCODING_ASSUMED" }] },
      },
    });
  });
});

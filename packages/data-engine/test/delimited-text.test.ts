import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DataEngine,
  detectFormat,
  resolveDelimitedText,
  sniffDelimitedDialect,
  stageTabularInput,
} from "../src/index.js";

const engine = new DataEngine();
const temporary: string[] = [];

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
  return Buffer.from(
    [...text].map((character) => {
      const code = CP1250[character] ?? character.charCodeAt(0);
      if (code > 0xff) throw new Error(`unmapped fixture character ${character}`);
      return code;
    }),
  );
}

const SLOVENIAN_ROWS =
  'id;obcina;opis;znesek\r\n1;Škofja Loka;"čšž; ČŠŽ";558,01\r\n2;Žalec;Črnomelj;95830,46\r\n';
const EXPECTED_ROWS = [
  { id: "1", obcina: "Škofja Loka", opis: "čšž; ČŠŽ", znesek: "558,01" },
  { id: "2", obcina: "Žalec", opis: "Črnomelj", znesek: "95830,46" },
];

async function file(name: string, contents: string | Uint8Array): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "klopsi-delimited-"));
  temporary.push(directory);
  const path = join(directory, name);
  await writeFile(path, contents);
  return path;
}

async function stageRows(path: string, textOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), "klopsi-delimited-stage-"));
  temporary.push(directory);
  const stage = await stageTabularInput({
    input: path,
    databasePath: join(directory, "data.duckdb"),
    xlsxRowsPath: join(directory, "rows.ndjson"),
    xlsxSharedStringsByteLimit: 1024 * 1024,
    textOptions,
  });
  try {
    const reader = await stage.connection.runAndReadAll("SELECT * FROM data ORDER BY id");
    return { rows: reader.getRowObjectsJson(), text: stage.text };
  } finally {
    await stage.close();
  }
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("delimiter sniffing", () => {
  it("ignores delimiters inside quoted fields", () => {
    expect(sniffDelimitedDialect('a;b\n1;"x;y;z"\n2;"p"\n')).toBe(";");
  });

  it("prefers the consistent delimiter over decimal commas", () => {
    expect(sniffDelimitedDialect("a;b\n1;5,5\n2;7\n3;1,2,3\n")).toBe(";");
  });

  it("accepts a majority delimiter only when asked to be relaxed", () => {
    const ragged = "a;b\n1;2\n3;4;5\n6;7\n";
    expect(sniffDelimitedDialect(ragged)).toBeUndefined();
    expect(sniffDelimitedDialect(ragged, { relaxed: true })).toBe(";");
    expect(sniffDelimitedDialect("name\nx;y\nz\n", { relaxed: true })).toBeUndefined();
  });

  it("ignores the partial last record of a truncated sample", () => {
    expect(sniffDelimitedDialect("a|b|c\n1|2|3\n4|5", { truncated: true })).toBe("|");
  });

  it.each([
    [",", "a,b\n1,2\n"],
    ["\t", "a\tb\n1\t2\n"],
    ["|", "a|b\n1|2\n"],
  ] as const)("detects %j", (delimiter, text) => {
    expect(sniffDelimitedDialect(text)).toBe(delimiter);
  });
});

describe("delimited text interpretation", () => {
  it("falls back to Windows-1250 for semicolon data that is not valid UTF-8", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    await expect(detectFormat(path)).resolves.toMatchObject({
      format: "csv",
      encoding: "windows-1250",
      delimiter: ";",
    });
    await expect(resolveDelimitedText(await detectFormat(path))).resolves.toEqual({
      encoding: "windows-1250",
      encodingSource: "fallback",
      delimiter: ";",
      delimiterSource: "content",
    });
    const preview = await engine.preview(path);
    expect(preview).toMatchObject({
      format: "csv",
      encoding: "windows-1250",
      delimiter: ";",
      columns: ["id", "obcina", "opis", "znesek"],
      rows: EXPECTED_ROWS,
      warnings: [expect.objectContaining({ code: "TEXT_ENCODING_ASSUMED", severity: "warning" })],
    });
  });

  it("keeps UTF-8 semicolon data as UTF-8", async () => {
    const path = await file("utf8.csv", SLOVENIAN_ROWS);

    await expect(engine.preview(path)).resolves.toMatchObject({
      encoding: "utf-8",
      delimiter: ";",
      text: { encodingSource: "content", delimiterSource: "content" },
      rows: EXPECTED_ROWS,
      warnings: [],
    });
  });

  it("honours a UTF-8 byte-order mark without leaking it into the header", async () => {
    const path = await file(
      "bom.csv",
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SLOVENIAN_ROWS)]),
    );

    const preview = await engine.preview(path);
    expect(preview).toMatchObject({
      encoding: "utf-8",
      delimiter: ";",
      text: { encodingSource: "bom" },
      rows: EXPECTED_ROWS,
    });
    expect(preview.columns[0]).toBe("id");
  });

  it("leaves plain comma-separated UTF-8 input unchanged", async () => {
    const path = await file("plain.csv", "id,mesto\n1,Ljubljana\n2,Škofja Loka\n");

    await expect(engine.preview(path)).resolves.toMatchObject({
      format: "csv",
      encoding: "utf-8",
      delimiter: ",",
      rows: [
        { id: "1", mesto: "Ljubljana" },
        { id: "2", mesto: "Škofja Loka" },
      ],
      warnings: [],
    });
    await expect(stageRows(path)).resolves.toMatchObject({
      rows: [
        { id: "1", mesto: "Ljubljana" },
        { id: "2", mesto: "Škofja Loka" },
      ],
      text: { encoding: "utf-8", delimiter: "," },
    });
  });

  it("detects UTF-8 when the bounded sample ends inside a multi-byte character", async () => {
    const header = "id;name\n";
    const row = "1;aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
    let body = header;
    while (Buffer.byteLength(body) + Buffer.byteLength(row) < 64 * 1024 - 3) body += row;
    // Pad so that the two-byte "č" straddles the 64 KiB sample boundary.
    const padding = 64 * 1024 - 1 - Buffer.byteLength(body) - "2;".length;
    body += `2;${"b".repeat(padding)}č\n3;tail\n`;
    const bytes = Buffer.from(body);
    expect(bytes[64 * 1024 - 1]).toBe(0xc4);
    const path = await file("boundary.csv", bytes);

    await expect(detectFormat(path)).resolves.toMatchObject({
      format: "csv",
      encoding: "utf-8",
      delimiter: ";",
    });
  });

  it("falls back when invalid UTF-8 appears only after the bounded sample", async () => {
    const filler = "1;ascii only\n".repeat(6_000);
    const path = await file(
      "late.csv",
      Buffer.concat([Buffer.from(`id;name\n${filler}`), cp1250("2;Žiri\n")]),
    );

    expect((await detectFormat(path)).encoding).toBe("utf-8");
    await expect(resolveDelimitedText(await detectFormat(path))).resolves.toMatchObject({
      encoding: "windows-1250",
      encodingSource: "fallback",
    });
    const staged = await stageRows(path);
    expect(staged.rows.at(-1)).toEqual({ id: "2", name: "Žiri" });
  });

  it("applies explicit encoding and delimiter overrides", async () => {
    // 0xB9 is "š" in ISO-8859-2 but "ą" in Windows-1250.
    const path = await file("latin2.csv", Buffer.from([0x61, 0x7c, 0x62, 0x0a, 0xb9, 0x7c, 0x32]));

    await expect(engine.preview(path)).resolves.toMatchObject({ rows: [{ a: "ą", b: "2" }] });
    await expect(
      engine.preview(path, { encoding: "iso-8859-2", delimiter: "|" }),
    ).resolves.toMatchObject({
      encoding: "iso-8859-2",
      delimiter: "|",
      text: { encodingSource: "override", delimiterSource: "override" },
      rows: [{ a: "š", b: "2" }],
      warnings: [],
    });
    await expect(engine.preview(path, { delimiter: "," })).resolves.toMatchObject({
      columns: ["a|b"],
    });
  });

  it("rejects an explicit encoding that cannot decode the file", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    await expect(engine.preview(path, { encoding: "utf-8" })).rejects.toMatchObject({
      code: "TEXT_ENCODING_MISMATCH",
      exitCode: 6,
      suggestion: expect.stringContaining("--encoding"),
    });
    await expect(stageRows(path, { encoding: "utf-8" })).rejects.toMatchObject({
      code: "TEXT_ENCODING_MISMATCH",
    });
  });

  it("refuses to guess an encoding for binary-looking delimited input", async () => {
    const path = await file("binary.csv", Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0x00, 0xff, 0x01]));

    await expect(engine.preview(path)).rejects.toMatchObject({
      code: "TEXT_ENCODING_UNDETECTED",
      exitCode: 6,
    });
  });
});

describe("delimited staging, schema, validation, and conversion", () => {
  it("stages Windows-1250 semicolon data through UTF-8 transcoding", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    await expect(stageRows(path)).resolves.toEqual({
      rows: [
        { id: "1", obcina: "Škofja Loka", opis: "čšž; ČŠŽ", znesek: "558,01" },
        { id: "2", obcina: "Žalec", opis: "Črnomelj", znesek: "95830,46" },
      ],
      text: {
        encoding: "windows-1250",
        encodingSource: "fallback",
        delimiter: ";",
        delimiterSource: "content",
      },
    });
  });

  it("stages UTF-8 semicolon data with and without a byte-order mark", async () => {
    const plain = await file("utf8.csv", SLOVENIAN_ROWS);
    const bom = await file(
      "bom.csv",
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SLOVENIAN_ROWS)]),
    );

    expect((await stageRows(plain)).rows).toHaveLength(2);
    expect((await stageRows(bom)).rows[0]).toMatchObject({ id: "1", obcina: "Škofja Loka" });
  });

  it("turns an unparseable delimited stage into a typed error", async () => {
    const path = await file("ragged.csv", "id;b\n1;2\n3;4;5\n6;7\n8;9\n");

    await expect(stageRows(path)).rejects.toMatchObject({
      code: "INVALID_TABULAR_DATA",
      exitCode: 6,
      suggestion: expect.stringContaining("--delimiter"),
      context: expect.objectContaining({ format: "csv", delimiter: ";", encoding: "utf-8" }),
    });
  });

  it("infers a schema and reports the interpretation", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    await expect(engine.inferSchema(path)).resolves.toMatchObject({
      format: "csv",
      text: { encoding: "windows-1250", delimiter: ";" },
      warnings: [expect.objectContaining({ code: "TEXT_ENCODING_ASSUMED" })],
      fields: [
        expect.objectContaining({ name: "id", type: "integer" }),
        expect.objectContaining({ name: "obcina", type: "string" }),
        expect.objectContaining({ name: "opis", type: "string" }),
        expect.objectContaining({ name: "znesek", type: "string" }),
      ],
    });
  });

  it("validates Windows-1250 data with a warning instead of an encoding error", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    const result = await engine.validate(path);
    expect(result).toMatchObject({
      valid: true,
      format: "csv",
      text: { encoding: "windows-1250", delimiter: ";" },
      errors: [],
    });
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: "TEXT_ENCODING_ASSUMED" }),
    );
  });

  it("reports an encoding error when validation is forced to the wrong encoding", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));

    await expect(engine.validate(path, { encoding: "utf-8" })).resolves.toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: "INVALID_ENCODING" })],
    });
  });

  it("converts Windows-1250 data to UTF-8 and records the interpretation", async () => {
    const path = await file("legacy.csv", cp1250(SLOVENIAN_ROWS));
    const output = join(path, "..", "out.json");

    const result = await engine.convert({
      input: path,
      output,
      targetFormat: "json",
      force: false,
    });

    expect(JSON.parse(await readFile(output, "utf8"))).toEqual([
      { id: 1, obcina: "Škofja Loka", opis: "čšž; ČŠŽ", znesek: "558,01" },
      { id: 2, obcina: "Žalec", opis: "Črnomelj", znesek: "95830,46" },
    ]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: "TEXT_ENCODING_ASSUMED" }),
    );
    const provenance = JSON.parse(await readFile(`${output}.provenance.json`, "utf8")) as {
      transformations: { details: Record<string, unknown> }[];
    };
    expect(provenance.transformations[0]?.details).toMatchObject({
      sourceFormat: "csv",
      sourceEncoding: "windows-1250",
      sourceDelimiter: ";",
    });
  });
});

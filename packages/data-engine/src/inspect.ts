import { stat } from "node:fs/promises";
import { EXIT_CODES, KlopsiError } from "@klopsi/domain";
import { readDelimited, recordsToRows } from "./csv.js";
import { delimitedTextWarnings, resolveDelimitedText } from "./delimited-text.js";
import { detectFormat } from "./detect.js";
import { previewWithDuckDb } from "./duckdb-import.js";
import { previewNativeJson, previewNdjson } from "./json.js";
import { normalizeInput } from "./sample.js";
import type {
  DataEngineOptions,
  DataInput,
  DataInspection,
  DataPreview,
  DataRow,
  InferredFieldType,
  InferredSchema,
  PreviewOptions,
  SupportedInputFormat,
} from "./types.js";
import { listSheets, previewXlsx } from "./xlsx.js";
import { validateData } from "./validate.js";
import { convertData } from "./convert.js";
import type { ConversionOptions } from "./types.js";
import { previewXml } from "./xml.js";
import { DEFAULT_PCAXIS_LIMITS, previewPcAxis } from "./pcaxis.js";

function supported(format: string): format is SupportedInputFormat {
  return ["csv", "tsv", "json", "ndjson", "xlsx", "parquet", "xml", "pcaxis"].includes(format);
}

function unsupported(format: string): never {
  const archive = format === "zip";
  throw new KlopsiError({
    code: archive ? "DOWNLOAD_ONLY_FORMAT" : "UNSUPPORTED_FORMAT",
    message: archive
      ? "ZIP archives are download-only and cannot be previewed directly."
      : `The detected format '${format}' is not supported for data inspection.`,
    exitCode: EXIT_CODES.UNSUPPORTED,
    suggestion: archive
      ? "Download the archive, extract a supported tabular file, then preview that file."
      : "Download or convert the resource to CSV, TSV, JSON, NDJSON, XLSX, Parquet, XML, or PC-Axis.",
    context: { format },
  });
}

function columnsFor(rows: readonly DataRow[]): readonly string[] {
  const columns = new Set<string>();
  for (const row of rows) for (const column of Object.keys(row)) columns.add(column);
  return [...columns];
}

function validCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function inferredType(value: unknown): InferredFieldType | "null" {
  if (value === null || value === undefined || value === "") return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "double";
  if (value instanceof Date) return "timestamp";
  const text = String(value).trim();
  if (/^(?:true|false)$/iu.test(text)) return "boolean";
  if (/^[+-]?\d+$/u.test(text)) return "integer";
  if (/^[+-]?(?:\d+\.\d*|\d*\.\d+|\d+[eE][+-]?\d+)$/u.test(text)) return "double";
  if (validCalendarDate(text)) return "date";
  if (/^\d{4}-\d{2}-\d{2}T/u.test(text) && !Number.isNaN(Date.parse(text))) return "timestamp";
  return "string";
}

function mergeTypes(types: readonly InferredFieldType[]): InferredFieldType {
  const unique = new Set(types);
  if (unique.size === 0) return "string";
  if (unique.size === 1) return types[0] ?? "string";
  if ([...unique].every((type) => type === "integer" || type === "double")) return "double";
  return "string";
}

export class DataEngine {
  private readonly defaultPreviewLimit: number;
  private readonly jsonNativeByteLimit: number;
  private readonly xlsxSharedStringsByteLimit: number;

  constructor(private readonly options: DataEngineOptions = {}) {
    this.defaultPreviewLimit = options.defaultPreviewLimit ?? 20;
    this.jsonNativeByteLimit = options.jsonNativeByteLimit ?? 1024 * 1024;
    this.xlsxSharedStringsByteLimit = options.xlsxSharedStringsByteLimit ?? 16 * 1024 * 1024;
  }

  async inspect(input: DataInput): Promise<DataInspection> {
    const detection = await detectFormat(input);
    const details = await stat(detection.path);
    const sheets =
      detection.format === "xlsx"
        ? await listSheets(detection.path, this.xlsxSharedStringsByteLimit)
        : undefined;
    return {
      ...detection,
      sizeBytes: details.size,
      ...(sheets === undefined ? {} : { sheets }),
    };
  }

  async preview(input: DataInput, options: PreviewOptions = {}): Promise<DataPreview> {
    const limit = options.limit ?? this.defaultPreviewLimit;
    if (!Number.isSafeInteger(limit) || limit <= 0)
      throw new KlopsiError({
        code: "INVALID_PREVIEW_LIMIT",
        message: "Preview row limit must be a positive integer.",
        exitCode: EXIT_CODES.INVALID_INPUT,
      });
    const detection = await detectFormat(input);
    if (!supported(detection.format)) unsupported(detection.format);
    if (detection.format === "pcaxis") {
      this.options.onAdapter?.("pcaxis");
      return previewPcAxis(detection.path, { limit }, this.options.pcAxisLimits);
    }
    if (detection.format === "csv" || detection.format === "tsv") {
      this.options.onAdapter?.(detection.format);
      let parsed;
      const text = await resolveDelimitedText(detection, {
        ...(options.encoding === undefined ? {} : { encoding: options.encoding }),
        ...(options.delimiter === undefined ? {} : { delimiter: options.delimiter }),
      });
      try {
        parsed = await readDelimited(detection.path, text.delimiter, {
          limit,
          encoding: text.encoding,
        });
      } catch (error) {
        if (error instanceof KlopsiError) throw error;
        throw new KlopsiError({
          code: "INVALID_TABULAR_DATA",
          message: "The delimited file cannot be parsed.",
          exitCode: EXIT_CODES.INTEGRITY_FAILURE,
          suggestion:
            "Repair quoting, escaping, and record boundaries, or override the detected dialect with --delimiter or --encoding.",
          context: { path: detection.path, delimiter: text.delimiter, encoding: text.encoding },
          cause: error,
        });
      }
      const rows = recordsToRows(parsed.headers, parsed.records);
      return {
        format: detection.format,
        encoding: text.encoding,
        delimiter: text.delimiter,
        text,
        columns: parsed.headers,
        rows,
        returnedCount: rows.length,
        truncated: parsed.truncated,
        warnings: delimitedTextWarnings(text),
      };
    }
    if (detection.format === "xlsx") {
      this.options.onAdapter?.("xlsx");
      const preview = await previewXlsx(
        detection.path,
        options.sheet,
        limit,
        this.xlsxSharedStringsByteLimit,
      );
      return { format: "xlsx", ...preview, returnedCount: preview.rows.length };
    }
    if (detection.format === "xml")
      return previewXml(
        detection.path,
        {
          limit,
          ...(options.recordPath === undefined ? {} : { recordPath: options.recordPath }),
        },
        this.options.xmlLimits,
      );
    let result: { readonly rows: readonly DataRow[]; readonly truncated: boolean };
    if (detection.format === "ndjson") {
      if ((await stat(detection.path)).size <= this.jsonNativeByteLimit) {
        this.options.onAdapter?.("ndjson");
        result = await previewNdjson(detection.path, limit);
      } else {
        this.options.onAdapter?.("duckdb-ndjson");
        result = await previewWithDuckDb(detection.path, "ndjson", limit);
      }
    } else if (
      detection.format === "json" &&
      (await stat(detection.path)).size <= this.jsonNativeByteLimit
    ) {
      this.options.onAdapter?.("native-json");
      result = await previewNativeJson(detection.path, limit);
    } else {
      this.options.onAdapter?.(detection.format === "json" ? "duckdb-json" : "duckdb-parquet");
      result = await previewWithDuckDb(detection.path, detection.format, limit);
    }
    const columns = columnsFor(result.rows);
    return {
      format: detection.format,
      columns,
      rows: result.rows,
      returnedCount: result.rows.length,
      truncated: result.truncated,
      warnings: [],
    };
  }

  async inferSchema(input: DataInput, options: PreviewOptions = {}): Promise<InferredSchema> {
    let limit = options.limit ?? 500;
    const pcAxisRecordLimit =
      this.options.pcAxisLimits?.maxEmittedRecords ?? DEFAULT_PCAXIS_LIMITS.maxEmittedRecords;
    if (limit > pcAxisRecordLimit) {
      const detection = await detectFormat(input);
      if (detection.format === "pcaxis") limit = pcAxisRecordLimit;
    }
    const preview = await this.preview(input, { ...options, limit });
    const codeColumns = new Set(preview.codeColumns ?? []);
    const fields = preview.columns.map((name) => {
      const values = preview.rows.map((row) => row[name]);
      const nonNull = values.filter((value) => inferredType(value) !== "null");
      const evidence = [...new Set(nonNull.map((value) => JSON.stringify(value)))]
        .slice(0, 3)
        .map((value) => JSON.parse(value) as unknown);
      return {
        name,
        type: codeColumns.has(name)
          ? "string"
          : mergeTypes(nonNull.map((value) => inferredType(value) as InferredFieldType)),
        nullable: preview.truncated || nonNull.length !== values.length,
        evidence,
      };
    });
    return {
      fields,
      sampledRows: preview.rows.length,
      format: preview.format,
      ...(preview.sheet === undefined ? {} : { sheet: preview.sheet }),
      ...(preview.text === undefined ? {} : { text: preview.text, warnings: preview.warnings }),
    };
  }

  validate(input: DataInput, options: PreviewOptions = {}) {
    return validateData(this, normalizeInput(input), options, {
      maxRecords: this.options.validationMaxRecords ?? 100_000,
      maxRecordBytes: this.options.validationMaxRecordBytes ?? 16 * 1024 * 1024,
      maxTotalBytes: this.options.validationMaxTotalBytes ?? 256 * 1024 * 1024,
      maxColumns: this.options.validationMaxColumns ?? 1_024,
      maxStateBytes: this.options.validationMaxStateBytes ?? 64 * 1024 * 1024,
      maxIssueGroups: this.options.validationMaxIssueGroups ?? 10_000,
      xlsxSharedStringsByteLimit: this.xlsxSharedStringsByteLimit,
      ...(this.options.xmlLimits === undefined ? {} : { xmlLimits: this.options.xmlLimits }),
      ...(this.options.pcAxisLimits === undefined
        ? {}
        : { pcAxisLimits: this.options.pcAxisLimits }),
    });
  }

  convert(options: ConversionOptions) {
    return convertData(options, this.options, this.xlsxSharedStringsByteLimit);
  }
}

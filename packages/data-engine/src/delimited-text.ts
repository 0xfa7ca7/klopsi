import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { EXIT_CODES, KlopsiError } from "@klopsi/domain";
import { SAMPLE_BYTES } from "./sample.js";
import {
  LEGACY_FALLBACK_ENCODING,
  byteOrderMarkEncoding,
  hasBinaryControlBytes,
  sniffDelimitedDialect,
  type DelimitedDialect,
  type SupportedTextEncoding,
} from "./text-decoding.js";
import type { FormatDetection, ValidationIssue } from "./types.js";

/** Explicit caller overrides for how delimited text is read. */
export interface DelimitedTextOptions {
  readonly encoding?: SupportedTextEncoding;
  readonly delimiter?: DelimitedDialect;
}

/**
 * How a delimited file is read, and why. `fallback` means the file had no
 * byte-order mark and was not valid UTF-8, so the legacy code page was assumed.
 */
export interface DelimitedTextInterpretation {
  readonly encoding: SupportedTextEncoding;
  readonly encodingSource: "bom" | "content" | "fallback" | "override";
  readonly delimiter: DelimitedDialect;
  readonly delimiterSource: "content" | "default" | "override";
}

const ENCODING_LABELS: Readonly<Record<SupportedTextEncoding, string>> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
  "windows-1250": "Windows-1250",
  "iso-8859-2": "ISO-8859-2",
  "windows-1252": "Windows-1252",
};

function mismatch(path: string, encoding: SupportedTextEncoding, cause: unknown): KlopsiError {
  return new KlopsiError({
    code: "TEXT_ENCODING_MISMATCH",
    message: `The file is not valid ${ENCODING_LABELS[encoding]} text.`,
    exitCode: EXIT_CODES.INTEGRITY_FAILURE,
    suggestion:
      "Omit --encoding to detect the encoding, or pass --encoding with the encoding the publisher used (for example windows-1250).",
    context: { path, encoding },
    cause,
  });
}

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(SAMPLE_BYTES);
    const { bytesRead } = await handle.read(head, 0, SAMPLE_BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Streams the whole file through a fatal UTF-8 decoder without buffering it. */
async function validUtf8File(path: string, signal?: AbortSignal): Promise<boolean> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of createReadStream(path)) {
      signal?.throwIfAborted();
      decoder.decode(chunk as Uint8Array, { stream: true });
    }
    decoder.decode();
    return true;
  } catch (error) {
    if (signal?.aborted === true) throw error;
    return false;
  }
}

/**
 * Decides how a CSV/TSV file is read. Explicit overrides win. Otherwise a
 * byte-order mark decides the encoding; without one the file is UTF-8 when the
 * whole file decodes as UTF-8 (checked in one bounded-memory streaming pass, so
 * a late non-UTF-8 byte cannot slip past the sample) and Windows-1250 if not.
 * The delimiter is sniffed from the first 64 KiB decoded with that encoding.
 */
export async function resolveDelimitedText(
  detection: Pick<FormatDetection, "path" | "format">,
  overrides: DelimitedTextOptions = {},
  signal?: AbortSignal,
): Promise<DelimitedTextInterpretation> {
  const head = await readHead(detection.path);
  let encoding: SupportedTextEncoding;
  let encodingSource: DelimitedTextInterpretation["encodingSource"];
  const marked = byteOrderMarkEncoding(head);
  if (overrides.encoding !== undefined) {
    encoding = overrides.encoding;
    encodingSource = "override";
  } else if (marked !== undefined) {
    encoding = marked;
    encodingSource = "bom";
  } else if (await validUtf8File(detection.path, signal)) {
    encoding = "utf-8";
    encodingSource = "content";
  } else if (!hasBinaryControlBytes(head)) {
    encoding = LEGACY_FALLBACK_ENCODING;
    encodingSource = "fallback";
  } else
    throw new KlopsiError({
      code: "TEXT_ENCODING_UNDETECTED",
      message:
        "The file is not valid UTF-8 and contains control bytes, so its text encoding cannot be detected.",
      exitCode: EXIT_CODES.INTEGRITY_FAILURE,
      suggestion:
        "Check that the file is delimited text. If it is, pass --encoding with the encoding the publisher used.",
      context: { path: detection.path },
    });

  if (overrides.delimiter !== undefined)
    return {
      encoding,
      encodingSource,
      delimiter: overrides.delimiter,
      delimiterSource: "override",
    };
  // Non-fatal on purpose: an invalid byte must not hide the delimiter. Decoding
  // errors are reported by the fatal streaming decoder when the data is read.
  const sample = new TextDecoder(encoding).decode(head, { stream: true });
  const sniffed = sniffDelimitedDialect(sample, {
    truncated: head.length === SAMPLE_BYTES,
    relaxed: true,
  });
  return sniffed === undefined
    ? {
        encoding,
        encodingSource,
        delimiter: detection.format === "tsv" ? "\t" : ",",
        delimiterSource: "default",
      }
    : { encoding, encodingSource, delimiter: sniffed, delimiterSource: "content" };
}

/** The warning attached to results whose encoding was assumed, not proven. */
export function delimitedTextWarnings(
  text: DelimitedTextInterpretation | undefined,
): readonly ValidationIssue[] {
  if (text?.encodingSource !== "fallback") return [];
  return [
    {
      code: "TEXT_ENCODING_ASSUMED",
      severity: "warning",
      message: `The file has no byte-order mark and is not valid UTF-8; it was read as ${ENCODING_LABELS[text.encoding]}.`,
      recommendation:
        "Check non-ASCII characters in the result. If they look wrong, pass --encoding with the encoding the publisher used.",
      context: { encoding: text.encoding },
    },
  ];
}

/**
 * Decodes a file to text chunk by chunk with a fatal decoder, dropping any
 * byte-order mark. Memory use is bounded by the read chunk size.
 */
export async function* decodedTextChunks(
  path: string,
  encoding: SupportedTextEncoding,
  signal?: AbortSignal,
): AsyncGenerator<string, void, undefined> {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const source = createReadStream(path);
  try {
    for await (const chunk of source) {
      signal?.throwIfAborted();
      let text: string;
      try {
        text = decoder.decode(chunk as Uint8Array, { stream: true });
      } catch (error) {
        throw mismatch(path, encoding, error);
      }
      if (text.length > 0) yield text;
    }
    let rest: string;
    try {
      rest = decoder.decode();
    } catch (error) {
      throw mismatch(path, encoding, error);
    }
    if (rest.length > 0) yield rest;
  } finally {
    source.destroy();
  }
}

/**
 * Reads the whole file through the fatal decoder and discards the text, so an
 * encoding taken on trust (a byte-order mark or an override) is verified before
 * the bytes are handed to a reader that would report a less useful error.
 */
export async function assertDecodable(
  path: string,
  encoding: SupportedTextEncoding,
  signal?: AbortSignal,
): Promise<void> {
  for await (const chunk of decodedTextChunks(path, encoding, signal)) void chunk;
}

/** A text stream of the decoded file, suitable for piping into a CSV parser. */
export function decodedTextStream(
  path: string,
  encoding: SupportedTextEncoding,
  signal?: AbortSignal,
): Readable {
  return Readable.from(decodedTextChunks(path, encoding, signal), { objectMode: false });
}

/**
 * Streams `path` into a new private UTF-8 file at `output` (no byte-order
 * mark), honouring backpressure. The destination must not exist.
 */
export async function transcodeToUtf8(
  path: string,
  output: string,
  encoding: SupportedTextEncoding,
  signal?: AbortSignal,
): Promise<void> {
  const source = decodedTextStream(path, encoding, signal);
  const destination = createWriteStream(output, { flags: "wx", mode: 0o600 });
  if (signal === undefined) await pipeline(source, destination);
  else await pipeline(source, destination, { signal });
}

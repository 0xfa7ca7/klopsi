export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be";
export type DelimitedDialect = "," | "\t" | ";" | "|";

/** Encodings KLOPSI can decode delimited text from. This is a closed allowlist. */
export const SUPPORTED_TEXT_ENCODINGS = [
  "utf-8",
  "utf-16le",
  "utf-16be",
  "windows-1250",
  "iso-8859-2",
  "windows-1252",
] as const;
export type SupportedTextEncoding = (typeof SUPPORTED_TEXT_ENCODINGS)[number];

/** Encoding assumed for delimited text that has no BOM and is not valid UTF-8. */
export const LEGACY_FALLBACK_ENCODING = "windows-1250" satisfies SupportedTextEncoding;

export const DELIMITER_NAMES = {
  comma: ",",
  semicolon: ";",
  tab: "\t",
  pipe: "|",
} as const satisfies Readonly<Record<string, DelimitedDialect>>;
export type DelimiterName = keyof typeof DELIMITER_NAMES;

export function delimiterName(delimiter: DelimitedDialect): DelimiterName {
  return (Object.keys(DELIMITER_NAMES) as DelimiterName[]).find(
    (name) => DELIMITER_NAMES[name] === delimiter,
  ) as DelimiterName;
}

export function byteOrderMarkEncoding(head: Uint8Array): TextEncoding | undefined {
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return "utf-8";
  return undefined;
}

export function detectTextEncoding(head: Uint8Array): TextEncoding {
  return byteOrderMarkEncoding(head) ?? "utf-8";
}

/**
 * Strictly decodes a bounded sample as BOM-declared UTF-16 or UTF-8. A sample
 * that is only the head of a larger file may end inside a multi-byte character;
 * pass `truncated` so that an incomplete final sequence is not treated as invalid.
 */
export function decodeTextSample(
  bytes: Uint8Array,
  options: { readonly truncated?: boolean } = {},
):
  | {
      readonly text: string;
      readonly encoding: TextEncoding;
    }
  | undefined {
  const encoding = detectTextEncoding(bytes);
  try {
    return {
      text: new TextDecoder(encoding, { fatal: true })
        .decode(bytes, { stream: options.truncated === true })
        .replace(/^\uFEFF/u, ""),
      encoding,
    };
  } catch {
    return undefined;
  }
}

/**
 * True when the bytes contain C0 control characters that do not occur in text
 * (anything below 0x20 except tab, line feed, form feed, and carriage return).
 * Single-byte code pages decode every byte, so this is the guard that keeps
 * binary content from being "detected" as legacy text.
 */
export function hasBinaryControlBytes(bytes: Uint8Array): boolean {
  for (const byte of bytes)
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d)
      return true;
  return false;
}

/** Decodes a sample that is not valid UTF-8 as the legacy fallback code page. */
export function decodeLegacyTextSample(bytes: Uint8Array):
  | {
      readonly text: string;
      readonly encoding: typeof LEGACY_FALLBACK_ENCODING;
    }
  | undefined {
  if (bytes.length === 0 || hasBinaryControlBytes(bytes)) return undefined;
  return {
    text: new TextDecoder(LEGACY_FALLBACK_ENCODING).decode(bytes),
    encoding: LEGACY_FALLBACK_ENCODING,
  };
}

const CANDIDATE_DELIMITERS = [",", "\t", ";", "|"] as const;
const SNIFFED_RECORDS = 20;

function consistentDelimiter(
  counts: readonly Readonly<Record<DelimitedDialect, number>>[],
): DelimitedDialect | undefined {
  if (counts.length < 2) return undefined;
  const first = counts[0] as Readonly<Record<DelimitedDialect, number>>;
  return CANDIDATE_DELIMITERS.filter(
    (delimiter) =>
      first[delimiter] > 0 && counts.every((record) => record[delimiter] === first[delimiter]),
  ).sort((left, right) => first[right] - first[left])[0];
}

/**
 * For input already known to be delimited: the candidate that splits the
 * header and gives most records (a strict majority) the header's field count.
 * This tolerates a few ragged or trailing junk rows.
 */
function majorityDelimiter(
  counts: readonly Readonly<Record<DelimitedDialect, number>>[],
): DelimitedDialect | undefined {
  if (counts.length < 2) return undefined;
  const first = counts[0] as Readonly<Record<DelimitedDialect, number>>;
  const matches = (delimiter: DelimitedDialect): number =>
    counts.filter((record) => record[delimiter] === first[delimiter]).length;
  return CANDIDATE_DELIMITERS.filter(
    (delimiter) => first[delimiter] > 0 && matches(delimiter) * 2 > counts.length,
  ).sort((left, right) => matches(right) - matches(left) || first[right] - first[left])[0];
}

/** Counts candidate delimiters per record, ignoring quoted fields. */
function quotedRecordCounts(
  text: string,
  truncated: boolean,
): readonly Readonly<Record<DelimitedDialect, number>>[] {
  const records: Record<DelimitedDialect, number>[] = [];
  let current: Record<DelimitedDialect, number> = { ",": 0, "\t": 0, ";": 0, "|": 0 };
  let blank = true;
  let inQuotes = false;
  let complete = true;
  for (const character of text) {
    complete = false;
    if (character === '"') {
      inQuotes = !inQuotes;
      blank = false;
    } else if (!inQuotes && (character === "\n" || character === "\r")) {
      if (!blank) records.push(current);
      current = { ",": 0, "\t": 0, ";": 0, "|": 0 };
      blank = true;
      complete = true;
      if (records.length >= SNIFFED_RECORDS) return records;
    } else {
      if (!inQuotes && (CANDIDATE_DELIMITERS as readonly string[]).includes(character))
        current[character as DelimitedDialect] += 1;
      if (character.trim().length > 0) blank = false;
    }
  }
  // A trailing record without a newline is whole only when the text is whole
  // and no quoted field is left open.
  if (!complete && !blank && !truncated && !inQuotes) records.push(current);
  return records;
}

function lineCounts(
  text: string,
  truncated: boolean,
): readonly Readonly<Record<DelimitedDialect, number>>[] {
  const lines = text.split(/\r?\n/u);
  if (truncated) lines.pop();
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, SNIFFED_RECORDS)
    .map((line) => ({
      ",": line.split(",").length - 1,
      "\t": line.split("\t").length - 1,
      ";": line.split(";").length - 1,
      "|": line.split("|").length - 1,
    }));
}

/**
 * Sniffs the delimiter from a bounded text sample: the candidate that occurs
 * the same non-zero number of times in every sampled record wins, preferring
 * the most frequent. Quoted fields are honoured first; if stray quotes defeat
 * that, a plain per-line count is used. `relaxed` additionally accepts a
 * delimiter that fits only a majority of records; use it only for input whose
 * format is already known to be delimited text.
 */
export function sniffDelimitedDialect(
  text: string,
  options: { readonly truncated?: boolean; readonly relaxed?: boolean } = {},
): DelimitedDialect | undefined {
  const truncated = options.truncated === true;
  const quoted = quotedRecordCounts(text, truncated);
  return (
    consistentDelimiter(quoted) ??
    consistentDelimiter(lineCounts(text, truncated)) ??
    (options.relaxed === true ? majorityDelimiter(quoted) : undefined)
  );
}

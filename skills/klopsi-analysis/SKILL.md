---
name: klopsi-analysis
description: "Use when profiling, querying, or converting bounded data, including ZIP, XML, JSON, XLSX, Parquet, or query exports."
---

# klopsi-analysis

> **Prerequisite:** Read [klopsi-shared](../klopsi-shared/SKILL.md) before executing these commands.

Profile columns, analyze tabular inputs with bounded read-only SQL, or convert supported formats. Generated for `klopsi` 0.0.3.

## Workflow

- Preview and validate input, then run `klopsi profile` to learn column types, nulls, and ranges before writing a bounded query.
- Convert an input and then verify the generated provenance record.

## Capability guide

### Choose a supported input

- Query or convert CSV, TSV, JSON, NDJSON, XLSX, Parquet, ZIP, XML, or dense PC-Axis only after inspection identifies usable tabular content.
- Use a resolved `--entry`, `--record-path`, or `--sheet` whenever ZIP, XML, or XLSX input is ambiguous.
- CSV/TSV encoding (byte-order mark, then valid UTF-8, otherwise Windows-1250) and delimiter (comma, semicolon, tab, or pipe) are detected and reported as `text` in the output; when a `TEXT_ENCODING_ASSUMED` warning appears and characters look wrong, or columns are split wrongly, retry with `--encoding` or `--delimiter`.
- PC-Axis is input-only: convert it to CSV, TSV, JSON, NDJSON, XLSX, or Parquet, never to PC-Axis.
- In staged PC-Axis rows, keep `__code` fields as strings and interpret a source-symbol null as `value IS NULL` with the original token in `value__symbol`; do not confuse it with numeric zero.

### Profile columns before querying

- Run `klopsi profile <input> --json` to get one row per staged column with `type`, `count`, `nullCount`, `nullPercent`, `distinctApprox`, `min`, `max`, and numeric `mean` and `stddev`.
- Use the reported column names and DuckDB types to write correctly quoted SQL; `min` and `max` are text so large integers stay exact, capped at 256 characters with `minTruncated`/`maxTruncated` flags, and `distinctApprox` is an estimate.
- For FLOAT and DOUBLE columns, `mean` and `stddev` exclude NaN, infinities, and magnitudes of 1e150 or more; query those values directly when they matter.
- Profile shares query staging, cache, and time, memory, and thread bounds; it accepts the same `--sheet`, `--entry`, and `--record-path` selectors and the same CSV/TSV `--delimiter` and `--encoding` overrides, reports the detected `text` interpretation in metadata, and fails with exit 7 on timeout or cancellation.

### Run bounded read-only SQL

- Use one read-only `SELECT`, `WITH ... SELECT`, or `VALUES` statement, with an explicit `--limit` and a suitable timeout.
- Keep global query row, time, memory, and thread bounds appropriate to the requested result; correct exit 7 rather than retrying the same query.
- Never splice user-supplied values into SQL text; write `$name` placeholders and pass each value with repeatable `--param name=value`, or `name:int=`, `name:double=`, `name:bool=`, `name:date=` for typed values.
- Put long or multi-line SQL in a UTF-8 file and pass `--sql-file <path>` (or `--sql-file -` for piped stdin) instead of shell-quoting it with `--sql`; use exactly one of the two.
- Treat exit 2 `QUERY_PARAM_*` errors as an argument mismatch: supply every placeholder listed in `context.missing`, drop names in `context.unused`, and correct invalid typed values.

### Export query results

- Use `--output` for a bounded query export and choose a new path unless the user explicitly authorizes `--force`.
- Run `provenance verify` on an important query export before reporting it as a final artifact.

### Convert safely

- Choose a supported conversion target and `--output`; use `--spreadsheet-safe` for CSV or XLSX intended for spreadsheet software.
- Validate or inspect the converted result and use `provenance verify`; do not overwrite an existing destination without authorization.

## Commands

### `profile`

Summarize per-column statistics for tabular data.

```sh
klopsi profile <input> [options]
```

#### Arguments

| Argument | Values | Description |
| --- | --- | --- |
| `<input>` | — | local path or canonical resource reference |

#### Options

| Option | Required | Values | Conflicts | Description |
| --- | --- | --- | --- | --- |
| `--timeout-ms <milliseconds>` | no | milliseconds | — | hard profile deadline |
| `--sheet <name>` | no | name | — | XLSX sheet name |
| `--entry <path>` | no | path | — | ZIP data entry path |
| `--record-path <path>` | no | path | — | XML record element path |
| `--delimiter <name>` | no | `comma`, `semicolon`, `tab`, `pipe` | — | CSV/TSV field delimiter (default: detected) |
| `--encoding <name>` | no | `utf-8`, `utf-16le`, `utf-16be`, `windows-1250`, `iso-8859-2`, `windows-1252` | — | CSV/TSV text encoding (default: detected) |
| `--allow-insecure-http` | no | — | — | allow HTTP for this invocation |
| `--allow-private-network` | no | — | — | allow private network addresses for this invocation |


### `query`

Run one sandboxed read-only query over tabular data.

```sh
klopsi query <input> [options]
```

#### Arguments

| Argument | Values | Description |
| --- | --- | --- |
| `<input>` | — | local path or canonical resource reference |

#### Options

| Option | Required | Values | Conflicts | Description |
| --- | --- | --- | --- | --- |
| `--sql <query>` | no | query | `--sql-file` | one SELECT, WITH ... SELECT, or VALUES statement (or use --sql-file) |
| `--sql-file <path>` | no | path | `--sql` | read the statement from a UTF-8 file, or stdin with - (or use --sql) |
| `--param <name=value>` | no | name=value | — | bind a $name placeholder (repeatable; typed name:type=value with int, double, bool, or date) |
| `--limit <rows>` | no | rows | — | maximum returned rows |
| `--timeout-ms <milliseconds>` | no | milliseconds | — | hard query deadline |
| `--sheet <name>` | no | name | — | XLSX sheet name |
| `--entry <path>` | no | path | — | ZIP data entry path |
| `--record-path <path>` | no | path | — | XML record element path |
| `--delimiter <name>` | no | `comma`, `semicolon`, `tab`, `pipe` | — | CSV/TSV field delimiter (default: detected) |
| `--encoding <name>` | no | `utf-8`, `utf-16le`, `utf-16be`, `windows-1250`, `iso-8859-2`, `windows-1252` | — | CSV/TSV text encoding (default: detected) |
| `--output <path>` | no | path | — | export bounded results (.csv, .tsv, .json, .ndjson) |
| `--force` | no | — | — | replace an existing output |
| `--allow-insecure-http` | no | — | — | allow HTTP for this invocation |
| `--allow-private-network` | no | — | — | allow private network addresses for this invocation |


### `convert`

Convert tabular data between supported formats.

```sh
klopsi convert <input> --to <format> --output <path> [options]
```

#### Arguments

| Argument | Values | Description |
| --- | --- | --- |
| `<input>` | — | local path or canonical resource reference |

#### Options

| Option | Required | Values | Conflicts | Description |
| --- | --- | --- | --- | --- |
| `--to <format>` | yes | `csv`, `tsv`, `json`, `ndjson`, `xlsx`, `parquet` | — | destination data format |
| `--output <path>` | yes | path | — | destination file path |
| `--sheet <name>` | no | name | — | XLSX sheet name |
| `--entry <path>` | no | path | — | ZIP data entry path |
| `--record-path <path>` | no | path | — | XML record element path |
| `--delimiter <name>` | no | `comma`, `semicolon`, `tab`, `pipe` | — | CSV/TSV field delimiter (default: detected) |
| `--encoding <name>` | no | `utf-8`, `utf-16le`, `utf-16be`, `windows-1250`, `iso-8859-2`, `windows-1252` | — | CSV/TSV text encoding (default: detected) |
| `--force` | no | — | — | replace an existing regular destination |
| `--spreadsheet-safe` | no | — | — | prefix formula-like string values |
| `--allow-insecure-http` | no | — | — | allow HTTP for this invocation |
| `--allow-private-network` | no | — | — | allow private network addresses for this invocation |

## Safety

- Keep SQL read-only and bounded.
- Confirm before replacing an existing output with --force.

## Related skills

- [klopsi-resources](../klopsi-resources/SKILL.md)
- [klopsi-validation](../klopsi-validation/SKILL.md)
- [klopsi-provenance](../klopsi-provenance/SKILL.md)

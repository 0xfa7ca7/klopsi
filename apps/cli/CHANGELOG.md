# klopsi

## 0.0.4

### Patch Changes

- 87e3039: Read Windows-1250 and semicolon-delimited CSV files without flags. Delimited text now detects its encoding (byte-order mark, valid UTF-8, otherwise Windows-1250) and delimiter (comma, semicolon, tab, pipe) with quote-aware sniffing, reports the result as `text` in preview, schema, validation, conversion, query, and profile output, and accepts `--encoding` and `--delimiter` overrides. Unreadable tabular input fails with a typed `INVALID_TABULAR_DATA` or `TEXT_ENCODING_MISMATCH` error instead of an internal error, and the query stage cache and provenance records include the encoding and delimiter that were used.
- 7b64f66: Retry transient failures when fetching remote content. Downloads, remote preview/query/convert/validate inputs, WFS requests, and `resource headers` probes now retry network errors, per-attempt timeouts, and HTTP 408/425/429/500/502/503/504 with jittered exponential backoff, honouring `Retry-After` up to 30 seconds. The new `--http-retries <number>` global option, `http.retries` config key, and `KLOPSI_HTTP_RETRIES` environment variable set the number of retries (default 2; 0 disables; at most 10). Each retry warns on stderr unless `--quiet` is set, `download` and `resource headers` report `meta.attempts` in JSON output, and partial bytes from a failed attempt are always discarded.

  Cancelling a remote fetch now reports the new `DOWNLOAD_CANCELLED` error code (exit 4). This includes an abort during a request, during a backoff wait, or while waiting for the destination lock. Previously, a caller abort during a fetch surfaced as `DOWNLOAD_FAILED`.

- c3d0328: Make HTTP status failures name the request. When a remote server answers a download, remote preview/query/convert/validate input, or WFS request with an error status, `DOWNLOAD_HTTP_ERROR` now names the host in its message ("The download from ipi.eprostor.gov.si returned HTTP 404."), prints the requested URL on a `URL:` line in human output, and carries `context.url`, `context.host`, and `context.status` (plus `context.redirectChain` after redirects) in structured output. The URL is the one that produced the status, after Klopsi's own query rewriting and after redirects, with userinfo removed and secret-looking query values redacted. A suggestion fits the status: 404/410 point at a dead catalogue link or retired service, 401/403 at restricted access, and retryable statuses at `--http-retries`. Error codes and exit codes are unchanged; callers that matched the exact old message `The download returned HTTP <status>.` should read `context.status` instead.
- 8f54ed1: Add `klopsi profile <input>` and `client.query.profile()` for per-column statistics (type, non-null and null counts, null percentage, approximate distinct count, text-rendered min/max capped at 256 characters, and numeric mean and standard deviation that skip non-finite float values) over any tabular input accepted by `klopsi query`, using the same staged-database cache, read-only worker sandbox, and time, memory, and thread bounds. Interrupting `query` or `profile` while the input is still being staged now exits 7 with `QUERY_CANCELLED` instead of an internal error. Query results too large for a single IPC write (for example, 5,000 rows of 100-character text) are now delivered instead of failing with `QUERY_WORKER_EXIT`.
- 03a142d: Make `klopsi query` scriptable and injection-safe. `--sql-file <path|->` reads the statement from a bounded (1 MiB), BOM-tolerant UTF-8 file or piped stdin, and exactly one of `--sql` or `--sql-file` is now required. Repeatable `--param name=value` (or typed `name:int|double|bool|date=value`) binds DuckDB `$name` placeholders through prepared statements instead of string interpolation. Invalid, duplicate, missing, or unused parameters exit 2 with typed `QUERY_PARAM_*` errors. Bound parameters appear in `meta.parameters` and in query-export provenance alongside the SQL. The SDK `query.execute` accepts `parameters`.
- 901e6f1: Replace ExcelJS with a bounded in-house XLSX reader and writer, removing the deprecated `inflight`, `rimraf@2`, `glob@7`, `fstream`, `lodash.isequal`, and `uuid@8` packages from installs (fixes #42). Date-formatted XLSX cells are now read as wall-clock text (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`, no time zone) while time-only and elapsed formats stay numeric, exported dates carry a date-time number format, and malformed or oversized workbooks fail with `INVALID_XLSX_DATA` or `XLSX_LIMIT_EXCEEDED`.

## 0.0.3

### Patch Changes

- Update dependencies: DuckDB Node binding and the pinned DuckDB UI CLI to 2.0.1, the pinned Agent Skills installer to `skills@1.10.1` (adds detection for fx, Grok Build, Kimchi, MiniMax Code, Posit Assistant, and Sarvam Code, and the new Kilo and Reasonix home locations), plus commander, undici, unzipit, and string-width.
- 29e7243: Update runtime dependencies (undici, zod, csv-parse, open, fflate, ipaddr.js, string-width) to patched releases.

## 0.0.2

### Patch Changes

- 08c98cc: Add agent-only static and interactive HTML dashboard skills with self-contained offline templates, bounded presentation contracts, nested skill resources, and a shared artifact verifier.
- f0a5bde: Add `klopsi duckdb open` for representing and exploring acquired or computed tabular data in a writable DuckDB workbench backed by a read-only source attachment, an explicitly authorized optional DuckDB CLI installer, and a broad `klopsi-dataset-workbench` Agent Skill with optional `Example queries` notebook guidance.
- 4d18b1e: Add guided bare-command onboarding and polished, color-aware human output for Agent Skills setup while preserving structured output.

## 0.0.1

### Initial release

- Ship the production CLI and TypeScript SDK for Slovenian public data, including catalogue discovery, secure downloads and caching, previews, validation, conversion, bounded read-only queries, provenance, configuration, diagnostics, shell completion, and WFS access.
- Add resilient support for delimited, JSON, NDJSON, XLSX, Parquet, ZIP, and XML resources with bounded inspection and conversion workflows.
- Use a centrally generated, digest-verified catalogue snapshot by default, with explicit refresh and live traversal modes and no silent fallback.
- Include installable Agent Skills with complete user-focused data workflows, offline skill generation, and automatic agent-host setup through the pinned installer.
- Publish one tested npm tarball through GitHub trusted publishing with provenance, exact-byte cross-platform verification, and immutable GitHub Release assets.

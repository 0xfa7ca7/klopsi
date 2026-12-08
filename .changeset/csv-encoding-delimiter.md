---
"klopsi": patch
---

Read Windows-1250 and semicolon-delimited CSV files without flags. Delimited text now detects its encoding (byte-order mark, valid UTF-8, otherwise Windows-1250) and delimiter (comma, semicolon, tab, pipe) with quote-aware sniffing, reports the result as `text` in preview, schema, validation, conversion, query, and profile output, and accepts `--encoding` and `--delimiter` overrides. Unreadable tabular input fails with a typed `INVALID_TABULAR_DATA` or `TEXT_ENCODING_MISMATCH` error instead of an internal error, and the query stage cache and provenance records include the encoding and delimiter that were used.

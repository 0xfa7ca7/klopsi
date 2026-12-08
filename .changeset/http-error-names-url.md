---
"klopsi": patch
---

Make HTTP status failures name the request. When a remote server answers a download, remote preview/query/convert/validate input, or WFS request with an error status, `DOWNLOAD_HTTP_ERROR` now names the host in its message ("The download from ipi.eprostor.gov.si returned HTTP 404."), prints the requested URL on a `URL:` line in human output, and carries `context.url`, `context.host`, and `context.status` (plus `context.redirectChain` after redirects) in structured output. The URL is the one that produced the status, after Klopsi's own query rewriting and after redirects, with userinfo removed and secret-looking query values redacted. A suggestion fits the status: 404/410 point at a dead catalogue link or retired service, 401/403 at restricted access, and retryable statuses at `--http-retries`. Error codes and exit codes are unchanged; callers that matched the exact old message `The download returned HTTP <status>.` should read `context.status` instead.

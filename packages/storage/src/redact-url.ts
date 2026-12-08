const SECRET_PARAMETERS =
  /^(?:access[_-]?token|api[_-]?key|authorization|credential|key|password|secret|sig|signature|token)$/iu;

/**
 * Makes a URL safe to persist or print: drops userinfo and replaces the values of query
 * parameters whose names look secret-bearing. An unparsable URL is never echoed.
 */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()])
      if (SECRET_PARAMETERS.test(key)) url.searchParams.set(key, "REDACTED");
    return url.toString();
  } catch {
    return "[REDACTED_INVALID_URL]";
  }
}

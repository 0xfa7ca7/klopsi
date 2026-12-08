import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Downloader, redactUrl } from "@klopsi/storage";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }),
  );
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** Answers `/moved` with a redirect to `/gone?...` and everything else with `status`. */
async function serve(status: number): Promise<string> {
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/moved") === true) {
      response.writeHead(302, { location: "/gone?token=redirect-secret&layer=b" });
      response.end();
      return;
    }
    response.writeHead(status, { "retry-after": "0" });
    response.end("nope");
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("listen failed");
  return `127.0.0.1:${address.port}`;
}

async function fail(url: string, retries = 0): Promise<unknown> {
  const directory = await mkdtemp(join(tmpdir(), "klopsi-http-error-"));
  roots.push(directory);
  return new Downloader()
    .download({
      url,
      destination: join(directory, "file"),
      allowInsecureHttp: true,
      allowPrivateNetwork: true,
      limits: { maxBytes: 1_000, timeoutMs: 2_000, retries },
    })
    .catch((error: unknown) => error);
}

describe("redactUrl", () => {
  it("strips userinfo", () => {
    expect(redactUrl("https://user:pass@example.com/a?x=1")).toBe("https://example.com/a?x=1");
  });

  it.each([
    "token",
    "key",
    "apikey",
    "api_key",
    "access_token",
    "signature",
    "sig",
    "password",
    "secret",
    "TOKEN",
    "ApiKey",
    "Access_Token",
  ])("redacts the value of the %s query parameter", (name) => {
    const redacted = redactUrl(`https://example.com/wfs?service=WFS&${name}=hunter2&layer=a`);
    expect(redacted).toBe(`https://example.com/wfs?service=WFS&${name}=REDACTED&layer=a`);
    expect(redacted).not.toContain("hunter2");
  });

  it("keeps ordinary parameters and never echoes an unparsable URL", () => {
    expect(redactUrl("https://example.com/wfs?service=WFS&request=GetCapabilities")).toBe(
      "https://example.com/wfs?service=WFS&request=GetCapabilities",
    );
    expect(redactUrl("not a url?token=hunter2")).toBe("[REDACTED_INVALID_URL]");
  });
});

describe("HTTP status failures", () => {
  it("names the host and status and carries the redacted requested URL", async () => {
    const host = await serve(404);
    const error = await fail(`http://${host}/wfs?service=WFS&token=hunter2`);
    expect(error).toMatchObject({
      code: "DOWNLOAD_HTTP_ERROR",
      exitCode: 4,
      message: `The download from ${host} returned HTTP 404.`,
      context: {
        status: 404,
        host,
        url: `http://${host}/wfs?service=WFS&token=REDACTED`,
        attempts: 1,
      },
    });
    expect(JSON.stringify(error)).not.toContain("hunter2");
    expect((error as { suggestion: string }).suggestion).toMatch(/dead|retired/u);
    expect((error as { suggestion: string }).suggestion).toMatch(/dataset page/u);
  });

  it("reports the final URL after redirects together with the redirect chain", async () => {
    const host = await serve(410);
    const error = await fail(`http://${host}/moved?key=first-secret`);
    expect(error).toMatchObject({
      message: `The download from ${host} returned HTTP 410.`,
      context: {
        status: 410,
        url: `http://${host}/gone?token=REDACTED&layer=b`,
        redirectChain: [
          `http://${host}/moved?key=REDACTED`,
          `http://${host}/gone?token=REDACTED&layer=b`,
        ],
      },
    });
    expect(JSON.stringify(error)).not.toMatch(/first-secret|redirect-secret/u);
    expect((error as { suggestion: string }).suggestion).toMatch(/dead|retired/u);
  });

  it.each([401, 403])("says access is restricted for HTTP %i", async (status) => {
    const error = await fail(`http://${await serve(status)}/file`);
    expect(error).toMatchObject({ context: { status } });
    expect((error as { suggestion: string }).suggestion).toMatch(/restricted/u);
  });

  it("keeps the URL, attempts, and a retry-oriented suggestion for a retryable status", async () => {
    const host = await serve(503);
    const error = await fail(`http://${host}/file`, 1);
    expect(error).toMatchObject({
      message: `The download from ${host} returned HTTP 503.`,
      context: { status: 503, url: `http://${host}/file`, attempts: 2 },
    });
    expect((error as { suggestion: string }).suggestion).toMatch(/--http-retries/u);
  });

  it("omits the redirect chain when nothing redirected", async () => {
    const error = await fail(`http://${await serve(400)}/file`);
    expect((error as { context: Record<string, unknown> }).context).not.toHaveProperty(
      "redirectChain",
    );
  });
});

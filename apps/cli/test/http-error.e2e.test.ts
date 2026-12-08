import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let home: string;
let host: string;
let server: ReturnType<typeof createServer>;

/** Catalogue links for each loopback resource; every one of them answers with an HTTP error. */
const LINKS: Record<string, { path: string; format: string }> = {
  missing: { path: "/files/missing.csv?token=hunter2&part=1", format: "CSV" },
  forbidden: { path: "/files/forbidden.csv", format: "CSV" },
  wfs: { path: "/dead/wfs?service=WFS&request=GetCapabilities&apikey=hunter2", format: "WFS" },
};

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "klopsi-http-error-e2e-"));
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/resource_show") {
      const id = url.searchParams.get("id") ?? "";
      const link = LINKS[id];
      if (link === undefined) {
        response.writeHead(404).end();
        return;
      }
      json({
        success: true,
        result: {
          id,
          package_id: "dataset",
          name: id,
          url: `http://${host}${link.path}`,
          format: link.format,
        },
      });
      return;
    }
    if (url.pathname === "/package_show") {
      json({
        success: true,
        result: { id: "dataset", name: "dataset", title: "Dataset", notes: "", resources: [] },
      });
      return;
    }
    response.writeHead(url.pathname === "/files/forbidden.csv" ? 403 : 404, {
      "content-type": "text/plain",
    });
    response.end("404 page not found");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("listen failed");
  host = `127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
  await rm(home, { recursive: true, force: true });
});

async function cli(args: readonly string[]) {
  const child = spawn(process.execPath, [resolve("apps/cli/dist/main.js"), ...args], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      OPSI_BASE_URL: `http://${host}`,
      KLOPSI_CACHE_DIR: join(home, "cache"),
      KLOPSI_DOWNLOAD_DIR: join(home, "downloads"),
      KLOPSI_OFFLINE: "0",
      OPSI_REQUEST_INTERVAL_MS: "0",
      NO_COLOR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (value: string) => (stdout += value));
  child.stderr.on("data", (value: string) => (stderr += value));
  const [exitCode] = (await once(child, "exit")) as [number];
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  return { exitCode, stdout, stderr, json };
}

const NETWORK = ["--allow-insecure-http", "--allow-private-network"] as const;

describe("HTTP status failures name the request", () => {
  it("download: JSON carries the redacted URL, host, and status for a 404", async () => {
    const result = await cli(["download", "missing", "--resource", ...NETWORK, "--json"]);
    expect(result).toMatchObject({
      exitCode: 4,
      stderr: "",
      json: {
        data: null,
        error: {
          code: "DOWNLOAD_HTTP_ERROR",
          exitCode: 4,
          message: `The download from ${host} returned HTTP 404.`,
          suggestion: expect.stringMatching(/dead.*retired.*dataset page/u) as unknown,
          context: {
            status: 404,
            host,
            url: `http://${host}/files/missing.csv?token=REDACTED&part=1`,
            attempts: 1,
          },
        },
      },
    });
    expect(result.stdout).not.toContain("hunter2");
  });

  it("download: human output names host, status, full URL, and a recommendation", async () => {
    const result = await cli(["download", "missing", "--resource", ...NETWORK]);
    expect(result).toMatchObject({ exitCode: 4, stdout: "" });
    const lines = result.stderr.trimEnd().split("\n");
    expect(lines[0]).toBe(`DOWNLOAD_HTTP_ERROR: The download from ${host} returned HTTP 404.`);
    expect(lines[1]).toBe(`URL: http://${host}/files/missing.csv?token=REDACTED&part=1`);
    expect(lines[2]).toMatch(/^Suggestion: .*dataset page/u);
    expect(result.stderr).not.toContain("hunter2");
  });

  it("download: a 403 says access is restricted", async () => {
    const result = await cli(["download", "forbidden", "--resource", ...NETWORK, "--json"]);
    expect(result).toMatchObject({
      exitCode: 4,
      json: {
        error: {
          code: "DOWNLOAD_HTTP_ERROR",
          suggestion: expect.stringMatching(/restricted/u) as unknown,
          context: { status: 403, url: `http://${host}/files/forbidden.csv` },
        },
      },
    });
  });

  it("service inspect: reports the WFS URL Klopsi actually requested", async () => {
    const requested = `http://${host}/dead/wfs?apikey=REDACTED&service=WFS&request=GetCapabilities&version=2.0.0`;
    const structured = await cli(["service", "inspect", "opsi:resource:wfs", ...NETWORK, "--json"]);
    expect(structured).toMatchObject({
      exitCode: 4,
      json: {
        error: {
          code: "DOWNLOAD_HTTP_ERROR",
          message: `The download from ${host} returned HTTP 404.`,
          context: { status: 404, host, url: requested },
        },
      },
    });
    const human = await cli(["service", "inspect", "opsi:resource:wfs", ...NETWORK]);
    expect(human).toMatchObject({ exitCode: 4, stdout: "" });
    expect(human.stderr).toContain(
      `DOWNLOAD_HTTP_ERROR: The download from ${host} returned HTTP 404.\nURL: ${requested}\nSuggestion: `,
    );
    expect(`${structured.stdout}${human.stderr}`).not.toContain("hunter2");
  });

  it.each([
    ["query", ["query", "opsi:resource:missing", "--sql", "select 1"]],
    ["resource preview", ["resource", "preview", "missing"]],
    ["validate", ["validate", "opsi:resource:missing"]],
  ] as const)("%s: a remote input that 404s carries the same context", async (_name, args) => {
    const result = await cli([...args, ...NETWORK, "--json"]);
    expect(result).toMatchObject({
      exitCode: 4,
      json: {
        error: {
          code: "DOWNLOAD_HTTP_ERROR",
          context: {
            status: 404,
            url: `http://${host}/files/missing.csv?token=REDACTED&part=1`,
          },
        },
      },
    });
    expect(result.stdout).not.toContain("hunter2");
  });
});

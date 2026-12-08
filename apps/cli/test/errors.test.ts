import { EXIT_CODES, KlopsiError } from "@klopsi/domain";
import { describe, expect, it } from "vitest";
import { handleRuntimeError } from "../src/errors.js";

function io() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: { write: (value: string) => stdout.push(value) > 0 },
      stderr: { write: (value: string) => stderr.push(value) > 0 },
    },
  };
}

const httpError = new KlopsiError({
  code: "DOWNLOAD_HTTP_ERROR",
  message: "The download from example.com returned HTTP 404.",
  exitCode: EXIT_CODES.PROVIDER_FAILURE,
  suggestion: "Check the dataset page.",
  context: { status: 404, host: "example.com", url: "https://example.com/wfs?service=WFS" },
});

describe("readable errors", () => {
  it("prints the requested URL from the error context between message and suggestion", () => {
    const value = io();
    expect(handleRuntimeError(httpError, value.io)).toBe(4);
    expect(value.stdout).toEqual([]);
    expect(value.stderr.join("")).toBe(
      [
        "DOWNLOAD_HTTP_ERROR: The download from example.com returned HTTP 404.",
        "URL: https://example.com/wfs?service=WFS",
        "Suggestion: Check the dataset page.",
        "",
      ].join("\n"),
    );
  });

  it("strips terminal control characters from the URL line", () => {
    const value = io();
    handleRuntimeError(
      new KlopsiError({
        code: "DOWNLOAD_HTTP_ERROR",
        message: "failed",
        exitCode: EXIT_CODES.PROVIDER_FAILURE,
        context: { url: "https://example.com/\u001b[31mred" },
      }),
      value.io,
    );
    expect(value.stderr.join("")).not.toContain("\u001b");
  });

  it("prints no URL line when the context has none", () => {
    const value = io();
    handleRuntimeError(
      new KlopsiError({ code: "X", message: "failed", exitCode: EXIT_CODES.INVALID_INPUT }),
      value.io,
    );
    expect(value.stderr.join("")).toBe("X: failed\n");
  });

  it("keeps the URL in the structured error context", () => {
    const value = io();
    handleRuntimeError(httpError, value.io, { format: "json" });
    expect(JSON.parse(value.stdout.join(""))).toMatchObject({
      error: { context: { status: 404, url: "https://example.com/wfs?service=WFS" } },
    });
  });
});

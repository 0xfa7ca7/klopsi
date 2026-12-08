import { DELIMITER_NAMES, SUPPORTED_TEXT_ENCODINGS } from "@klopsi/data-engine";
import { describe, expect, it } from "vitest";
import {
  COMMAND_MANIFEST,
  DELIMITER_CHOICES,
  TEXT_ENCODING_CHOICES,
} from "../src/command-manifest.js";
import { textOptions } from "../src/text-options.js";

describe("delimited text CLI options", () => {
  it("offers exactly the encodings and delimiters the data engine supports", () => {
    expect([...TEXT_ENCODING_CHOICES]).toEqual([...SUPPORTED_TEXT_ENCODINGS]);
    expect([...DELIMITER_CHOICES]).toEqual(Object.keys(DELIMITER_NAMES));
  });

  it("maps delimiter names to characters and omits unset overrides", () => {
    expect(textOptions({})).toEqual({});
    expect(textOptions({ delimiter: "semicolon", encoding: "windows-1250" })).toEqual({
      delimiter: ";",
      encoding: "windows-1250",
    });
    expect(textOptions({ delimiter: "tab" })).toEqual({ delimiter: "\t" });
  });

  it("registers both overrides on every command that reads delimited data", () => {
    const commands = COMMAND_MANIFEST.filter((entry) =>
      entry.options.some((option) => option.flags.startsWith("--delimiter")),
    ).map((entry) => entry.path);

    expect(commands).toEqual([
      "dataset schema",
      "resource preview",
      "validate",
      "convert",
      "query",
      "profile",
      "duckdb open",
    ]);
    for (const path of commands)
      expect(
        COMMAND_MANIFEST.find((entry) => entry.path === path)?.options.map(
          (option) => option.flags,
        ),
      ).toContain("--encoding <name>");
  });
});

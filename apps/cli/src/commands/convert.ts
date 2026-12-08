import type { Command } from "commander";
import type { KlopsiClient } from "@klopsi/core";
import type { SupportedDataFormat } from "@klopsi/data-engine";
import type { CliContext } from "../context.js";
import { manifestCommand } from "../command-manifest.js";
import { textOptions, type TextCliOptions } from "../text-options.js";

export function registerConvertCommand(
  program: Command,
  context: CliContext,
  client: KlopsiClient,
): void {
  manifestCommand(program, "convert").action(
    async (
      input: string,
      options: {
        readonly to: SupportedDataFormat;
        readonly output: string;
        readonly sheet?: string;
        readonly entry?: string;
        readonly recordPath?: string;
        readonly force?: boolean;
        readonly spreadsheetSafe?: boolean;
        readonly allowInsecureHttp?: boolean;
        readonly allowPrivateNetwork?: boolean;
      } & TextCliOptions,
    ) => {
      const result = await client.conversions.convert(input, {
        output: options.output,
        targetFormat: options.to,
        ...(options.sheet === undefined ? {} : { sheet: options.sheet }),
        ...(options.entry === undefined ? {} : { entry: options.entry }),
        ...(options.recordPath === undefined ? {} : { recordPath: options.recordPath }),
        ...textOptions(options),
        force: options.force ?? false,
        spreadsheetSafe: options.spreadsheetSafe ?? false,
        allowInsecureHttp: options.allowInsecureHttp ?? false,
        allowPrivateNetwork: options.allowPrivateNetwork ?? false,
      });
      context.renderer?.write(result);
    },
  );
}

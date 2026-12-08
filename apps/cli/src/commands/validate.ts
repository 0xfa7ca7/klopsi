import { validateDatasetMetadata, validateResourceMetadata, type KlopsiClient } from "@klopsi/core";
import { EXIT_CODES, KlopsiError, parseCanonicalReference } from "@klopsi/domain";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { manifestCommand } from "../command-manifest.js";
import { textOptions, type TextCliOptions } from "../text-options.js";

export function registerValidateCommand(
  program: Command,
  context: CliContext,
  client: KlopsiClient,
): void {
  manifestCommand(program, "validate").action(
    async (
      input: string,
      options: {
        readonly metadata?: boolean;
        readonly sheet?: string;
        readonly entry?: string;
        readonly recordPath?: string;
        readonly allowInsecureHttp?: boolean;
        readonly allowPrivateNetwork?: boolean;
      } & TextCliOptions,
    ) => {
      const validation = options.metadata
        ? await validateMetadata(input, client)
        : await client.data.validate(input, {
            ...(options.sheet === undefined ? {} : { sheet: options.sheet }),
            ...(options.entry === undefined ? {} : { entry: options.entry }),
            ...(options.recordPath === undefined ? {} : { recordPath: options.recordPath }),
            ...textOptions(options),
            allowInsecureHttp: options.allowInsecureHttp ?? false,
            allowPrivateNetwork: options.allowPrivateNetwork ?? false,
          });
      if (!validation.valid)
        if (context.configuration?.output === "human") context.renderer?.write(validation.issues);
      if (!validation.valid)
        throw new KlopsiError({
          code: "VALIDATION_FAILED",
          message: `Validation found ${validation.errors.length} error(s).`,
          exitCode: EXIT_CODES.INTEGRITY_FAILURE,
          suggestion: "Review the reported issues and recommendations, then validate again.",
          context: { data: validation },
        });
      context.renderer?.write(validation);
    },
  );
}

async function validateMetadata(input: string, client: KlopsiClient) {
  const reference = parseCanonicalReference(input);
  if (reference.kind === "dataset")
    return validateDatasetMetadata(await client.datasets.get(reference.id, reference.providerId));
  if (reference.kind === "resource")
    return validateResourceMetadata(await client.resources.get(reference.id, reference.providerId));
  throw new KlopsiError({
    code: "METADATA_REFERENCE_REQUIRED",
    message: "Metadata validation requires a canonical dataset or resource reference.",
    exitCode: EXIT_CODES.INVALID_INPUT,
    suggestion: "Use <provider>:dataset:<id> or <provider>:resource:<id>.",
  });
}

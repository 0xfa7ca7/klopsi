import {
  DELIMITER_NAMES,
  type DelimitedTextOptions,
  type DelimiterName,
  type SupportedTextEncoding,
} from "@klopsi/data-engine";

/** The `--delimiter` / `--encoding` values as commander validated them. */
export interface TextCliOptions {
  readonly delimiter?: DelimiterName;
  readonly encoding?: SupportedTextEncoding;
}

export function textOptions(options: TextCliOptions): DelimitedTextOptions {
  return {
    ...(options.encoding === undefined ? {} : { encoding: options.encoding }),
    ...(options.delimiter === undefined ? {} : { delimiter: DELIMITER_NAMES[options.delimiter] }),
  };
}

import type { KlopsiClient } from "@klopsi/core";
import type { CatalogueSnapshotClient } from "@klopsi/catalogue-snapshot";
import { datasetId, EXIT_CODES, KlopsiError, parseCanonicalReference } from "@klopsi/domain";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { registerDatasetOpenCommand } from "./open.js";
import { manifestCommand } from "../command-manifest.js";
import { textOptions, type TextCliOptions } from "../text-options.js";

const DATASET_LIST_FIELDS = ["id", "title", "name"] as const;

interface DatasetListOptions {
  readonly live?: boolean;
  readonly refresh?: boolean;
}

function datasetListPaginationError(): KlopsiError {
  return new KlopsiError({
    code: "DATASET_LIST_PAGINATION_INVALID",
    message: "The provider returned a non-advancing dataset list page.",
    exitCode: EXIT_CODES.PROVIDER_FAILURE,
    suggestion: "Retry later or report the provider's pagination response.",
  });
}

function liveOfflineError(): KlopsiError {
  return new KlopsiError({
    code: "CATALOGUE_LIVE_OFFLINE",
    message: "Live dataset listing is unavailable in offline mode.",
    exitCode: EXIT_CODES.INVALID_INPUT,
    suggestion: "Remove --live to use a fresh cached catalogue snapshot.",
  });
}

function refreshOfflineError(): KlopsiError {
  return new KlopsiError({
    code: "CATALOGUE_REFRESH_OFFLINE",
    message: "Catalogue snapshot refresh is unavailable in offline mode.",
    exitCode: EXIT_CODES.INVALID_INPUT,
    suggestion: "Remove --refresh to use a fresh cached catalogue snapshot.",
  });
}

function unsupportedSnapshotFields(fields: readonly string[]): KlopsiError {
  return new KlopsiError({
    code: "CATALOGUE_SNAPSHOT_FIELD_UNSUPPORTED",
    message: "The catalogue snapshot does not contain every selected field.",
    exitCode: EXIT_CODES.INVALID_INPUT,
    suggestion: "Use only id, title, and name, or add --live to query OPSI directly.",
    context: { fields },
  });
}

async function listSnapshotDatasets(
  context: CliContext,
  catalogue: Pick<CatalogueSnapshotClient, "list">,
  options: DatasetListOptions,
): Promise<void> {
  const unsupported = (context.renderer?.fields ?? []).filter(
    (field) => !DATASET_LIST_FIELDS.includes(field as (typeof DATASET_LIST_FIELDS)[number]),
  );
  if (unsupported.length > 0) throw unsupportedSnapshotFields(unsupported);

  const result = await catalogue.list({ refresh: options.refresh === true });
  context.renderer?.write(
    result.datasets,
    {
      total: result.datasets.length,
      count: result.datasets.length,
      source: result.source,
      generatedAt: result.generatedAt,
      stale: false,
    },
    DATASET_LIST_FIELDS,
  );
}

async function listLiveDatasets(context: CliContext, client: KlopsiClient): Promise<void> {
  const buffered = [];
  let offset = 0;
  let total = 0;
  let count = 0;
  let pages = 0;
  let emittedPage = false;
  while (true) {
    const page = await client.search({ limit: 300, offset });
    pages += 1;
    if (pages === 1) total = page.total;
    if (page.nextOffset !== undefined && page.nextOffset <= offset)
      throw datasetListPaginationError();
    const items = page.items.map((summary) => {
      const rawName = summary.providerMetadata?.raw["name"];
      return { ...summary, name: typeof rawName === "string" ? rawName : undefined };
    });
    count += items.length;
    if (context.renderer?.streamsPages === true) {
      if (items.length > 0) {
        context.renderer.writePage(items, {
          firstPage: !emittedPage,
          defaultFields: DATASET_LIST_FIELDS,
        });
        emittedPage = true;
      }
    } else {
      buffered.push(...items);
    }
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  if (context.renderer?.streamsPages !== true) {
    context.renderer?.write(buffered, { total, count, pages, source: "live" }, DATASET_LIST_FIELDS);
  }
}

export function registerDatasetCommand(
  program: Command,
  context: CliContext,
  client: KlopsiClient,
  catalogue?: Pick<CatalogueSnapshotClient, "list">,
): void {
  registerDatasetOpenCommand(program, context, client);
  manifestCommand(program, "dataset list").action(async (options: DatasetListOptions) => {
    if (options.live === true) {
      if (context.configuration?.offline === true) throw liveOfflineError();
      await listLiveDatasets(context, client);
      return;
    }
    if (options.refresh === true && context.configuration?.offline === true) {
      throw refreshOfflineError();
    }
    if (catalogue === undefined) {
      throw new Error("Catalogue snapshot client is not configured.");
    }
    await listSnapshotDatasets(context, catalogue, options);
  });
  manifestCommand(program, "dataset show").action(async (id: string) => {
    context.renderer?.write(await client.datasets.get(datasetId(id)));
  });
  manifestCommand(program, "dataset resources").action(async (id: string) => {
    context.renderer?.write(await client.datasets.resources(datasetId(id)));
  });
  manifestCommand(program, "dataset schema").action(
    async (
      id: string,
      options: {
        readonly resource?: string;
        readonly sheet?: string;
        readonly entry?: string;
        readonly recordPath?: string;
        readonly allowInsecureHttp?: boolean;
        readonly allowPrivateNetwork?: boolean;
      } & TextCliOptions,
    ) => {
      const value = await client.datasets.get(datasetId(id));
      const tabular = value.resources.filter(
        (resource) =>
          ["csv", "tsv", "json", "jsonl", "ndjson", "xlsx", "parquet", "xml", "zip"].includes(
            resource.format?.toLowerCase() ?? "",
          ) ||
          [
            "text/csv",
            "text/tab-separated-values",
            "application/json",
            "application/x-ndjson",
            "application/ndjson",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.apache.parquet",
            "application/parquet",
            "application/xml",
            "text/xml",
            "application/zip",
          ].includes(resource.mediaType?.split(";", 1)[0]?.trim().toLowerCase() ?? ""),
      );
      let selected = options.resource;
      if (selected === undefined) {
        if (tabular.length !== 1)
          throw new KlopsiError({
            code: "AMBIGUOUS_RESOURCE",
            message: "Dataset schema requires an explicit resource selection.",
            exitCode: EXIT_CODES.INVALID_INPUT,
            suggestion: "Use --resource with one of the listed resource IDs.",
            context: { choices: tabular.map((resource) => `${resource.id}`) },
          });
        selected = `${tabular[0]?.id}`;
      }
      const selectedId = selected.includes(":") ? parseCanonicalReference(selected) : undefined;
      if (selectedId !== undefined && selectedId.kind !== "resource")
        throw new KlopsiError({
          code: "RESOURCE_REFERENCE_REQUIRED",
          message: "--resource must identify a resource.",
          exitCode: EXIT_CODES.INVALID_INPUT,
        });
      if (selectedId?.kind === "resource" && selectedId.providerId !== value.providerId)
        throw new KlopsiError({
          code: "RESOURCE_PROVIDER_MISMATCH",
          message: "Selected resource provider does not match the dataset provider.",
          exitCode: EXIT_CODES.INVALID_INPUT,
          context: { datasetProvider: value.providerId, resourceProvider: selectedId.providerId },
        });
      const matchId = selectedId?.kind === "resource" ? `${selectedId.id}` : selected;
      const resource = value.resources.find((candidate) => `${candidate.id}` === matchId);
      if (resource === undefined)
        throw new KlopsiError({
          code: "RESOURCE_NOT_IN_DATASET",
          message: `Resource '${matchId}' is not part of dataset '${id}'.`,
          exitCode: EXIT_CODES.INVALID_INPUT,
          context: { choices: value.resources.map((candidate) => `${candidate.id}`) },
        });
      const reference = resource.reference ?? `${resource.providerId}:resource:${resource.id}`;
      context.renderer?.write(
        await client.data.inferSchema(reference, {
          ...(options.sheet === undefined ? {} : { sheet: options.sheet }),
          ...(options.entry === undefined ? {} : { entry: options.entry }),
          ...(options.recordPath === undefined ? {} : { recordPath: options.recordPath }),
          ...textOptions(options),
          allowInsecureHttp: options.allowInsecureHttp ?? false,
          allowPrivateNetwork: options.allowPrivateNetwork ?? false,
        }),
      );
    },
  );
}

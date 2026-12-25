/** What went wrong when each error comes, as someone who has one would say it. */
import { Array, Option, Record } from "effect"
import type { ErrorsData, Mishap } from "../../src/reference/Data.ts"
import type { Entry } from "./exports.ts"
import type { Code } from "../../src/data/Doc.ts"
import type { Pages } from "./pages.ts"

export const mishaps: ReadonlyArray<{ readonly title: string; readonly errors: ReadonlyArray<string> }> = [
  {
    title: "A request to ComfyUI failed",
    errors: [
      "ComfyError.ComfyRequestError",
      "ComfyError.ComfyUnreachable",
      "ComfyError.ErrorStatus",
      "ComfyError.InvalidAnswer",
      "RpcGuards.Unauthorized",
      "RpcGuards.RateLimited",
      "PoolError.UploadNotCopied"
    ]
  },
  {
    title: "The workflow can\u{2019}t run as it is",
    errors: [
      "ComfyError.PromptValidationError",
      "ComfyPreflight.PreflightFailed",
      "Template.TemplateInvalid",
      "EditorWorkflow.ConversionFailed",
      "GraphCodegen.InvalidWorkflow"
    ]
  },
  { title: "The run ended early", errors: ["ComfyError.RunFailed", "ComfyError.RunInterrupted"] },
  {
    title: "ComfyUI isn\u{2019}t ready",
    errors: [
      "ComfyLifecycle.NotReady",
      "ComfyLifecycle.NotIdle",
      "PoolLifecycle.BackendNotReady",
      "PoolLifecycle.BackendNotIdle",
      "PoolError.NoAvailableBackend"
    ]
  },
  {
    title: "There is nothing by that name",
    errors: [
      "ComfyError.PromptNotFound",
      "ComfyError.WorkflowNotFound",
      "ComfyError.ModelMetadataNotFound",
      "ComfyError.AssetNotFound",
      "ComfyError.AssetFileMissing",
      "ComfyError.AssetBlobNotFound",
      "PoolError.UnknownBackend",
      "NodeCodegen.MissingNodeClasses",
      "ApiWorkflow.SingleNodeNotFound",
      "ApiWorkflow.UnknownNodes",
      "WorkflowView.UnknownName",
      "WorkflowView.AmbiguousName"
    ]
  },
  {
    title: "ComfyUI won\u{2019}t do it",
    errors: ["ComfyError.WorkflowExists", "ComfyError.AssetsDisabled", "ComfyError.AssetRefused"]
  },
  {
    title: "A file can\u{2019}t be used",
    errors: [
      "PngMetadata.InvalidPng",
      "ImageInfo.UnreadableImage",
      "ComfyError.UploadTooLarge",
      "WorkflowImage.DrawFailed",
      "Theme.ThemeInvalid",
      "NodeCodegen.Outdated",
      "NodeCodegen.Unreadable",
      "Cassette.InvalidCassette"
    ]
  },
  {
    title: "The program has to change",
    errors: [
      "ComfyConnection.InvalidOption",
      "PoolError.BackendRequired",
      "Graph.NoNodeId",
      "Cassette.NoRecording",
      "RpcCli.DefinitionError",
      "RpcMcp.DefinitionError"
    ]
  },
  {
    title: "The command has to change",
    errors: ["RpcCli.InvalidInput", "RpcCli.ConfirmationRequired", "RpcCli.ProcedureFailed"]
  }
]

/** An error by its module, as the lists above have it. */
const calledIn = ({ module, name }: Entry) => `${module.name}.${name}`

/** Those that no list above has. A test wants none. */
export const unplaced = (entries: ReadonlyArray<Entry>): ReadonlyArray<string> => {
  const placed = Array.flatMap(mishaps, ({ errors }) => errors)
  return Array.flatMap(entries, (entry) =>
    entry.kind === "error" && !Array.contains(placed, calledIn(entry)) ? [calledIn(entry)] : []
  )
}

export const errorsOf = (options: {
  readonly entries: ReadonlyArray<Entry>
  readonly pages: Pages
  readonly catching: (entry: Entry) => Code
}): ErrorsData => {
  const { catching, entries, pages } = options
  const errors = Array.filter(entries, ({ kind }) => kind === "error")
  const isAlone = (name: string) => Array.filter(errors, (each) => each.name === name).length === 1
  const all = Array.map(mishaps, (mishap): Mishap => ({
    title: mishap.title,
    errors: Array.flatMap(mishap.errors, (called) =>
      Option.toArray(
        Option.map(
          Array.findFirst(errors, (entry) => calledIn(entry) === called),
          (entry) => ({
            ...pages.exportOf(entry),
            to: entry.to,
            from: entry.module.from,
            id: isAlone(entry.name) ? entry.name : called,
            catching: catching(entry)
          })
        )
      )
    )
  }))
  const listed = Array.flatMap(all, ({ errors: each }) => each)
  const run = Option.flatMapNullishOr(
    Array.findFirst(entries, (entry) => calledIn(entry) === "ComfyRpcs.Run"),
    (entry) => pages.exportOf(entry).handling
  )
  return {
    ...Record.getSomes({
      example: Option.map(run, (code) => ({ title: "Everything that can go wrong with a run", code }))
    }),
    mishaps: all,
    names: pages.namesOf(
      listed,
      Array.map(listed, ({ to }) => to)
    ),
    fences: pages.fencesIn(Array.map(listed, ({ docs }) => docs))
  }
}

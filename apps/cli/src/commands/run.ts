/**
 * `comfy run <workflow>`: queues a workflow, prints one JSON line per event,
 * and with `--out` saves the files it saved.
 */
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  Record,
  Schema,
  Stream,
  String
} from "effect"
import { Command, Flag } from "effect/cli"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { type PngMetadata, Template } from "effect-comfy/workflow"
import { saveFiles, type UnsafeOutputPath } from "../internal/outputs.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { embedFlag, readTemplate, withoutWorkflow, workflowArgument } from "../internal/workflows.ts"

const RunEventJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent))
const DescriptionJson = Schema.fromJsonString(Schema.toCodecJson(Template.Description), { space: 2 })

// `key=value`, split at the first `=`, so the value can hold one too, or be
// empty, as a negative prompt can: `Flag.KeyValuePair` refuses an empty value.
const keyValue = (text: string): Option.Option<readonly [key: string, value: string]> =>
  Option.flatMap(String.indexOf(text, "="), (at) =>
    at === 0 ? Option.none() : Option.some([String.slice(text, 0, at), String.slice(text, at + 1)] as const)
  )

/**
 * The command. A declared error is printed as JSON; the rest are what reading
 * the workflow and saving its files can fail with.
 */
export const run: Subcommand<
  "run",
  PngMetadata.InvalidPng | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | UnsafeOutputPath,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "run",
  {
    workflow: workflowArgument(
      "workflow",
      "A workflow file (either format, or a PNG that ComfyUI saved), saved:<path> for one saved in ComfyUI, or gallery:<name> for one from its template gallery"
    ),
    set: Flag.String("set").pipe(
      Flag.withMetavar("key=value"),
      Flag.withDescription(
        'Set an input by address, title or settings name: --set Positive.text="a cat" --set 3.steps=30 (numbers in decimal), or --set Negative.text= to empty it'
      ),
      Flag.filterMap(
        (text) => keyValue(text),
        () => "key=value, with a key before the ="
      ),
      Flag.atLeast(0),
      Flag.map((pairs) => Record.fromEntries(pairs))
    ),
    upload: Flag.KeyValuePair("upload").pipe(
      Flag.withDescription("Upload a file for an input that takes one: --upload LoadImage.image=./cat.png"),
      Flag.optional
    ),
    only: Flag.String("only").pipe(
      Flag.withDescription("Run only this output node (id or title) and what it depends on; repeat for more"),
      Flag.atLeast(0)
    ),
    randomizeSeeds: Flag.Boolean("randomize-seeds").pipe(
      Flag.withDescription("Draw new values for the seeds that --set leaves out"),
      Flag.withDefault(false)
    ),
    settings: Flag.File("settings", { mustExist: true }).pipe(
      Flag.withDescription(
        "Template settings (names, descriptions, defaults). By default <workflow>.template.json, when there is one"
      ),
      Flag.optional
    ),
    params: Flag.Boolean("params").pipe(
      Flag.withDescription("List the inputs that can be set, with their types and values, and run nothing"),
      Flag.withDefault(false)
    ),
    front: Flag.Boolean("front").pipe(
      Flag.withDescription("Queue it ahead of the prompts already waiting"),
      Flag.withDefault(false)
    ),
    out: Flag.Directory("out").pipe(
      Flag.withDescription(
        "When the prompt succeeds, save the files it saved in ComfyUI's output folder (images, video, audio) in this directory, in the same subfolders; previews are not saved"
      ),
      Flag.optional
    ),
    embed: embedFlag
  },
  Effect.fnUntraced(function* (input) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    const { api, settings, source } = yield* readTemplate(input.workflow, input.settings)
    // An input given a file need not hold one the server has, as RunTemplate
    // does not check it either.
    const uploading = Record.keys(Option.getOrElse(input.upload, () => ({})))

    if (input.params) {
      // Every error DescribeTemplate declares is printed.
      const description = yield* comfy("DescribeTemplate", { source, settings, uploading }).pipe(
        Effect.catch((error) => printDeclared(error, "DescribeTemplate"))
      )
      return yield* Console.log(yield* Schema.encodeEffect(DescriptionJson)(description))
    }

    const { out } = input
    // Made before the prompt is queued, so that a directory that cannot be
    // made costs no run.
    if (Option.isSome(out)) {
      yield* fs.makeDirectory(out.value, { recursive: true })
    }
    // A plain run sends an API-format file as it is; anything else, and any
    // template flag, goes through the server's template check, which also
    // rejects inputs ComfyUI would ignore.
    const plain = Option.filter(
      api,
      () =>
        Record.isEmptyRecord(input.set) &&
        Option.isNone(input.upload) &&
        !Array.isReadonlyArrayNonEmpty(input.only) &&
        !input.randomizeSeeds &&
        settings === undefined
    )
    const asTemplate = Option.isNone(plain)
    const runTemplate = Stream.unwrap(
      Effect.gen(function* () {
        // Typed values are read by their input's type, which the server knows.
        const params = Record.isEmptyRecord(input.set)
          ? {}
          : Template.valuesFromText(
              (yield* comfy("DescribeTemplate", { source, settings, uploading })).parameters,
              input.set
            )
        const uploads = yield* Effect.forEach(
          Record.toEntries(Option.getOrElse(input.upload, () => ({}))),
          ([name, file]) =>
            Effect.map(fs.readFile(file), (bytes) => [name, { filename: path.basename(file), bytes }] as const)
        )
        return comfy("RunTemplate", {
          source,
          settings,
          params,
          uploads: Record.fromEntries(uploads),
          randomizeSeeds: input.randomizeSeeds,
          outputs: Array.isReadonlyArrayNonEmpty(input.only) ? input.only : undefined,
          front: input.front,
          extraData: input.embed ? undefined : withoutWorkflow
        })
      })
    )
    const events = Option.match(plain, {
      onNone: () => runTemplate,
      onSome: (workflow) => comfy("Run", { workflow, front: input.front })
    })
    return yield* events.pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          yield* Console.log(yield* Schema.encodeEffect(RunEventJson)(event))
          if (Option.isSome(out) && ComfySchema.RunEvent.guards.Succeeded(event)) {
            yield* saveFiles(out.value, event.outputs)
          }
        })
      ),
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, asTemplate ? "RunTemplate" : "Run")
      )
    )
  })
).pipe(Command.withDescription("Run a workflow file and print its progress as JSON lines."))

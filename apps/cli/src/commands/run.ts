/**
 * `comfy run <workflow>`: queues a workflow, prints one JSON line per event,
 * and with `--out` saves the files it saved.
 */
import {
  Array,
  Console,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  Record,
  Ref,
  Schema,
  Stream,
  String,
  Struct
} from "effect"
import { Command, Flag } from "effect/cli"
import { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { PoolRouting } from "effect-comfy/pool"
import { RunProfile, type RunRecord, RunRecorder, RunRecords } from "effect-comfy/records"
import { Template } from "effect-comfy/workflow"
import { comfyRecord, hostUrl } from "../internal/config.ts"
import { comfyTarget } from "../internal/local.ts"
import { saveFiles, type UnsafeOutputPath } from "../internal/outputs.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { sayWaiting } from "../internal/unanswered.ts"
import { about, Unusable } from "../internal/unusable.ts"
import { embedFlag, readTemplate, withoutWorkflow, workflowArgument } from "../internal/workflows.ts"

const RunEventJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent))
const DescriptionJson = Schema.fromJsonString(Schema.toCodecJson(Template.Description), { space: 2 })

// The workflow is asked for only for the record.
const asPrinted = (event: ComfySchema.RunEvent): ComfySchema.RunEvent =>
  ComfySchema.RunEvent.guards.Queued(event) ? Struct.omit(event, ["workflow"]) : event

// `key=value`, split at the first `=`, so the value can hold one too, or be
// empty, as a negative prompt can: `Flag.KeyValuePair` refuses an empty value.
const keyValue = (text: string): Option.Option<readonly [key: string, value: string]> =>
  Option.flatMap(String.indexOf(text, "="), (at) =>
    at === 0 ? Option.none() : Option.some([String.slice(text, 0, at), String.slice(text, at + 1)] as const)
  )

// Where the workflow came from, for the run's record.
const sourceOf = (file: string, source: ComfySchema.TemplateSource): RunRecord.Source =>
  ComfySchema.TemplateSource.match(source, {
    Inline: () => ({ kind: "file", name: file }) as const,
    Saved: ({ path }) => ({ kind: "saved", name: path }) as const,
    Gallery: ({ module, name }) =>
      ({ kind: "gallery", name: module === undefined ? name : `${module}/${name}` }) as const
  })

// Where the calls go: the host, and its backend that they are pinned to, or
// ComfyUI.
const destination = Effect.gen(function* () {
  const host = yield* hostUrl
  const headers = yield* RpcClient.CurrentHeaders
  return Option.isSome(host)
    ? { url: host.value.href, backend: Option.getOrUndefined(Headers.get(headers, PoolRouting.backendHeader)) }
    : { url: (yield* comfyTarget).baseUrl.href }
})

// What `--profile` found, or why it found nothing, once the run's record is written.
const sayProfile = Effect.fnUntraced(function* (records: RunRecords.RunRecords["Service"], promptId: string) {
  const record = yield* Effect.option(records.find(promptId))
  const { off = [], profile, unfinished = false } = Option.getOrUndefined(record)?.inside ?? {}
  if (profile !== undefined && RunProfile.isLooked(profile)) {
    return yield* Console.error(`${RunProfile.means(RunProfile.step(profile))} comfy trace show has the rest.`)
  }
  const why = Array.contains(off, "profile")
    ? "The add-on failed at it, and does not try again until ComfyUI is restarted. ComfyUI's log says why."
    : profile === undefined
      ? "ComfyUI needs the effect-comfy add-on for that, 0.4.0 or newer, and a comfy host does not pass on what it saw."
      : unfinished
        ? "ComfyUI did not say at the end of the run what it saw."
        : RunProfile.why(profile)
  return yield* Console.error(`--profile: no close look at the steps. ${why}`)
})

/**
 * The command. It keeps a record of the run in `RunRecords`, when there is
 * one. A declared error is printed as JSON; the rest are what reading
 * the workflow and saving its files can fail with.
 */
export const run: Subcommand<
  "run",
  Unusable | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | UnsafeOutputPath,
  ComfyClient.ComfyClient | Command.Environment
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
        'Set an input by address, title or settings name: --set Positive.text="a cat" --set 3.steps=30 (numbers in decimal, a list as JSON), or --set Negative.text= to empty it'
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
        'When the prompt succeeds, save the files it saved in ComfyUI\'s output folder (images, video, audio) in this directory, in the same subfolders; previews are not saved. A different file already there under the same name is kept, and the new one is saved as "name (2).png"'
      ),
      Flag.optional
    ),
    record: Flag.Boolean("record").pipe(
      Flag.withDescription(
        "Keep a record of the run on this computer: its settings, model names and times, with the prompt's text hidden. --no-record keeps none, and COMFY_RECORD=false turns it off for good"
      ),
      Flag.withFallbackConfig(comfyRecord)
    ),
    profile: Flag.Boolean("profile").pipe(
      Flag.withDescription(
        "Look closely at two steps of the sampler, for comfy trace show: what the GPU did in them, and what held it up. ComfyUI needs an NVIDIA GPU and the effect-comfy add-on, 0.4.0 or newer"
      ),
      Flag.withDefault(false)
    ),
    embed: embedFlag
  },
  Effect.fnUntraced(function* (input) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    const { api, settings, source } = yield* readTemplate(input.workflow, input.settings)
    const outputs = Array.isReadonlyArrayNonEmpty(input.only) ? input.only : undefined
    // What the run replaces need not be on the server, as RunTemplate does not check it either.
    const described = comfy("DescribeTemplate", {
      source,
      settings,
      replacing: Record.keys(input.set),
      uploading: Record.keys(Option.getOrElse(input.upload, () => ({}))),
      outputs
    })

    if (input.params) {
      // Every error DescribeTemplate declares is printed.
      const description = yield* described.pipe(Effect.catch((error) => printDeclared(error, "DescribeTemplate")))
      return yield* Console.log(yield* Schema.encodeEffect(DescriptionJson)(description))
    }

    const { out } = input
    // Made before the prompt is queued, so that a directory that cannot be
    // made costs no run.
    if (Option.isSome(out)) {
      yield* about(out.value)(fs.makeDirectory(out.value, { recursive: true }))
    }
    // A plain run sends an API-format file as it is; anything else, and any
    // template flag, goes through the server's template check, which also
    // rejects inputs ComfyUI would ignore.
    const plain = Option.filter(
      api,
      () =>
        Record.isEmptyRecord(input.set) &&
        Option.isNone(input.upload) &&
        outputs === undefined &&
        !input.randomizeSeeds &&
        settings === undefined
    )
    const asTemplate = Option.isNone(plain)
    const records = Option.filter(yield* Effect.serviceOption(RunRecords.RunRecords), () => input.record)
    if (input.profile && Option.isNone(records)) {
      return yield* new Unusable({
        given: "--profile",
        reason: "what it sees goes into the run's record: add --record"
      })
    }
    const asked = input.profile ? RunProfile.asking : undefined
    const runTemplate = Stream.unwrap(
      Effect.gen(function* () {
        // Typed values are read by their input's type, which the server knows.
        const params = Record.isEmptyRecord(input.set)
          ? {}
          : Template.valuesFromText((yield* described).parameters, input.set)
        const uploads = yield* Effect.forEach(
          Record.toEntries(Option.getOrElse(input.upload, () => ({}))),
          ([name, file]) =>
            Effect.map(
              about(file)(fs.readFile(file)),
              (bytes) => [name, { filename: path.basename(file), bytes }] as const
            )
        )
        return comfy("RunTemplate", {
          source,
          settings,
          params,
          uploads: Record.fromEntries(uploads),
          randomizeSeeds: input.randomizeSeeds,
          outputs,
          front: input.front,
          withWorkflow: Option.isSome(records),
          extraData: input.embed ? asked : { ...withoutWorkflow, ...asked }
        })
      })
    )
    const events = Option.match(plain, {
      onNone: () => runTemplate,
      onSome: (workflow) => comfy("Run", { workflow, front: input.front, extraData: asked })
    })
    const target = yield* Effect.orElseSucceed(destination, () => ({}))
    const recorded = Option.match(records, {
      onNone: () => events,
      onSome: (service) =>
        events.pipe(
          RunRecorder.record({
            workflow: Option.getOrUndefined(plain),
            source: sourceOf(path.resolve(input.workflow), source),
            comfy,
            ...target
          }),
          Stream.provideService(RunRecords.RunRecords, service)
        )
    })
    // Without ComfyUI, the first thing to happen is the error, after more than ten seconds.
    const waiting = yield* Effect.forkChild(Effect.delay(sayWaiting, "2 seconds"))
    const queued = yield* Ref.make(Option.none<string>())
    yield* recorded.pipe(
      Stream.onFirst(() => Fiber.interrupt(waiting)),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          yield* Console.log(yield* Schema.encodeEffect(RunEventJson)(asPrinted(event)))
          if (ComfySchema.RunEvent.guards.Queued(event)) {
            yield* Ref.set(queued, Option.some(event.promptId))
          }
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
    const looked = Option.all([Option.filter(records, () => input.profile), yield* Ref.get(queued)])
    return yield* Option.match(looked, {
      onNone: () => Effect.void,
      onSome: ([service, promptId]) => sayProfile(service, promptId)
    })
  })
).pipe(Command.withDescription("Run a workflow file and print its progress as JSON lines."))

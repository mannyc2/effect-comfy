/**
 * A command-line tool for your team: a few ComfyUI procedures as commands,
 * derived from their definitions, beside a command you write yourself.
 *
 *   bun run example examples/src/09-your-own-cli.ts --help
 *   bun run example examples/src/09-your-own-cli.ts get-queue
 *   bun run example examples/src/09-your-own-cli.ts list-models --folder checkpoints
 *   bun run example examples/src/09-your-own-cli.ts clear-queue --yes
 *   bun run example examples/src/09-your-own-cli.ts interrupt --any --yes
 *   bun run example examples/src/09-your-own-cli.ts paint "a fox at night" --set KSampler.steps=30
 *
 * The derived commands take one flag per field of the procedure's payload,
 * check it with the procedure's own schema before anything is sent, and print
 * the result as JSON. A procedure that changes or deletes something
 * (`clear-queue`, `interrupt`) runs only with `--yes`.
 *
 * `paint` runs a workflow saved in ComfyUI, `txt2img.json` unless
 * `--workflow` names another, with the prompt as its `prompt` input (a name
 * the workflow's settings give; see 08-mcp-server.ts).
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Config, Console, Effect, Layer, Option, Record, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfyRpcs, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { Template, WorkflowProblem } from "effect-comfy/workflow"

/**
 * The procedures that become commands, named in kebab case (`GetQueue` is
 * `get-queue`). Only these: a procedure added to ComfyUI's API later stays
 * off your tool until someone adds it here.
 */
const procedures = ["GetSystemStats", "GetQueue", "ListModels", "ClearQueue", "Interrupt"] as const

// What a `paint` run prints as it goes.
const describeEvent = ComfySchema.RunEvent.match({
  Queued: ({ queueNumber }) => Option.some(`Queued as #${queueNumber}`),
  Started: () => Option.none(),
  Cached: () => Option.none(),
  Executing: () => Option.none(),
  Progress: ({ value, max }) => Option.some(`  step ${value}/${max}`),
  ProgressState: () => Option.none(),
  Preview: () => Option.none(),
  Executed: () => Option.none(),
  Succeeded: ({ outputs }) =>
    Option.some(`Done: ${ComfySchema.imagesOf(outputs).length} image(s) in ComfyUI's output folder`)
})

/**
 * A command written by hand. Its flags and argument are parsed and checked
 * before the handler runs: `--workflow` must be a saved workflow's path, so
 * `--workflow ../etc/passwd` fails with the path's problem and sends nothing.
 */
const paint = Command.make(
  "paint",
  {
    prompt: Argument.String("prompt").pipe(Argument.withDescription("What to paint")),
    workflow: Flag.String("workflow").pipe(
      Flag.withDescription("The saved workflow to run"),
      Flag.withDefault("txt2img.json"),
      Flag.withSchema(ComfySchema.WorkflowPath)
    ),
    set: Flag.KeyValuePair("set").pipe(
      Flag.withDescription("Another input to set, as name=value (repeatable)"),
      Flag.withDefault({})
    )
  },
  Effect.fnUntraced(
    function* ({ prompt, workflow, set }) {
      const comfy = yield* ComfyClient.ComfyClient
      const source = ComfySchema.TemplateSource.cases.Saved.make({ path: workflow })
      const texts = { ...set, prompt }
      // Typed text such as "30" becomes the number the input takes. What it replaces isn't checked.
      const { parameters } = yield* comfy("DescribeTemplate", { source, replacing: Record.keys(texts) })
      const params = Template.valuesFromText(parameters, texts)
      return yield* comfy("RunTemplate", { source, params, randomizeSeeds: true }).pipe(
        Stream.runForEach((event) =>
          Option.match(describeEvent(event), { onNone: () => Effect.void, onSome: (line) => Console.log(line) })
        )
      )
    },
    // Problems with what was typed, or with the run, said plainly. Other
    // failures (ComfyUI unreachable, say) reach `runMain`, which prints them.
    Effect.catchTags({
      WorkflowNotFound: (error) => Console.error(error.message),
      TemplateInvalid: (error) =>
        Effect.forEach(error.problems, (problem) => Console.error(`- ${WorkflowProblem.describe(problem)}`), {
          discard: true
        }),
      PromptValidationError: (error) =>
        Console.error(`ComfyUI rejected the workflow: ${ComfyError.formatValidationError(error)}`),
      RunFailed: (error) => Console.error(`Node ${error.nodeId ?? "?"} failed: ${error.message}`),
      RunInterrupted: () => Console.error("Interrupted")
    })
  )
).pipe(Command.withDescription("Paint a picture with a saved workflow"))

/**
 * The whole tool. A derived command gets the client it calls ComfyUI through
 * when it runs, so `--help` needs none. Exported so the examples' tests can
 * run it.
 */
export const studio = Command.make("studio").pipe(
  Command.withDescription("Our team's ComfyUI tool"),
  Command.withSubcommands([
    paint,
    // `ComfyRpcs` is ComfyUI's API as procedures, the group `ComfyClient`
    // is typed by.
    ...RpcCli.subcommands(ComfyRpcs.ComfyRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose: procedures })
  ])
)

export const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  return yield* Command.runWith(studio, { version: "1.0.0" })(args)
})

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer]), NodeRuntime.runMain)
}

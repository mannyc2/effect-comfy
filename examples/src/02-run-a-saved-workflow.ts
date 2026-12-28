/**
 * Run a workflow saved in ComfyUI, setting its inputs by name.
 *
 * You build a workflow in ComfyUI's editor and save it (Workflow > Save).
 * This runs it from code with other values, without exporting anything:
 *
 *   bun run example examples/src/02-run-a-saved-workflow.ts
 *     lists the saved workflows
 *   bun run example examples/src/02-run-a-saved-workflow.ts portrait.json
 *     lists the inputs portrait.json takes, with their types and values
 *   bun run example examples/src/02-run-a-saved-workflow.ts portrait.json 6.text="a fox" KSampler.steps=30
 *     runs it with those values, and new seeds for the rest
 *
 * An input answers to its address, `<node id>.<input>` (`6.text`), and to
 * `<node title>.<input>` (`KSampler.steps`) when that means one input alone.
 * Rename a node in the editor (Positive, Negative, ...) to give its inputs
 * readable names.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Formatter, Layer, Option, Record, Schema, Stdio, Stream, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { NodeSpec, Template, WorkflowProblem } from "effect-comfy/workflow"

// What `RunTemplate` and `DescribeTemplate` take: a workflow saved in
// ComfyUI (`Saved`), one from its template gallery (`Gallery`), or one you
// send (`Inline`), in either of ComfyUI's formats. A saved workflow's path
// must be a relative `.json` path under ComfyUI's workflows folder; decoding
// it checks that before anything is sent, failing with a `SchemaError`.
const saved = (path: string) =>
  Effect.map(Schema.decodeEffect(ComfySchema.WorkflowPath)(path), (workflowPath) =>
    ComfySchema.TemplateSource.cases.Saved.make({ path: workflowPath })
  )

// What an input takes, in a few words.
const describeSpec = NodeSpec.InputSpec.match({
  // A template lists an input for links only when it takes a list in place of one.
  Link: ({ types }) => `a list (${Array.join(types, ", ")})`,
  Int: ({ min, max }) => `an integer from ${min ?? "-inf"} to ${max ?? "inf"}`,
  Float: ({ min, max }) => `a number from ${min ?? "-inf"} to ${max ?? "inf"}`,
  String: () => "text",
  Boolean: () => "true or false",
  Combo: ({ options }) => `one of ${options.length} choices`,
  DynamicCombo: ({ options }) => `one of ${options.length} options, each with inputs of its own`,
  DynamicGroup: ({ max, min }) => `from ${min} to ${max} rows of inputs`,
  Autogrow: ({ min }) => `a growing list of inputs, at least ${min}`,
  Dynamic: ({ type }) => `a group of ${type} inputs`,
  Opaque: ({ type }) => `a ${type}`
})

// One line per input: the names it answers to, what it takes, and its value.
const describeParameter = (parameter: Template.Parameter) => {
  const names = Array.join([parameter.address, ...parameter.names], ", ")
  const value = parameter.value === undefined ? "no value" : Formatter.format(parameter.value)
  return `  ${names}: ${describeSpec(parameter.spec)} (now ${value})`
}

// The events worth a line here; the rest are progress within a node.
const progress = ComfySchema.RunEvent.match({
  Queued: ({ queueNumber }) => `queued as #${queueNumber}`,
  Started: () => "started",
  Cached: ({ nodes }) => `reused ${nodes.length} cached node(s)`,
  Executing: ({ nodeId }) => `running node ${nodeId}`,
  Progress: ({ value, max }) => `  ${value}/${max}`,
  // ComfyUI reports every node that has started: running, finished or failed.
  ProgressState: ({ nodes }) => {
    const started = Record.values(nodes)
    return `  ${Array.countBy(started, (node) => node.state === "finished")} of ${started.length} started node(s) finished`
  },
  Preview: () => "preview",
  Executed: ({ nodeId }) => `node ${nodeId} finished`,
  Succeeded: () => "done"
})

/** Lists the saved workflows, as ComfyUI's workflow browser shows them. */
export const listWorkflows = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const workflows = yield* comfy("ListWorkflows")
  yield* Console.log(`${workflows.length} saved workflow(s):`)
  yield* Effect.forEach(workflows, (workflow) => Console.log(`  ${workflow.path}`), { discard: true })
})

/**
 * Checks a saved workflow against the server and lists every input that can
 * be set. Nothing is queued.
 */
export const describeWorkflow = Effect.fnUntraced(function* (path: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const description = yield* comfy("DescribeTemplate", { source: yield* saved(path) })
  yield* Console.log(`${path} takes:`)
  yield* Effect.forEach(description.parameters, (parameter) => Console.log(describeParameter(parameter)), {
    discard: true
  })
  return description
})

/**
 * Runs a saved workflow with `values` (typed as text, `name=value`) and
 * returns the images it saved.
 */
export const runWorkflow = Effect.fnUntraced(function* (path: string, texts: Readonly<Record<string, string>>) {
  const comfy = yield* ComfyClient.ComfyClient

  // Values typed as text are read by the type of the input each name means:
  // `KSampler.steps=30` becomes the number 30, `6.text=30` stays a string.
  // Values in code need no reading: pass `{ "KSampler.steps": 30 }`.
  // `replacing` leaves unchecked what the workflow holds there, such as a model
  // that this server lacks.
  const source = yield* saved(path)
  const { parameters } = yield* comfy("DescribeTemplate", { source, replacing: Record.keys(texts) })
  const params = Template.valuesFromText(parameters, texts)

  // `RunTemplate` checks every value against the server's node definitions
  // before queueing, and reports every problem at once in `TemplateInvalid`.
  // `randomizeSeeds` draws new seeds for those `params` leaves out, as the
  // editor does after each run; without it the workflow runs as saved.
  const last = yield* comfy("RunTemplate", { source, params, randomizeSeeds: true }).pipe(
    Stream.tap((event) => Console.log(progress(event))),
    Stream.runLast
  )
  return Option.flatMap(last, (event) =>
    ComfySchema.RunEvent.guards.Succeeded(event) ? Option.some(event.outputs) : Option.none()
  )
})

// `name=value` arguments, split at the first `=`.
const parseValues = (args: ReadonlyArray<string>): Record<string, string> =>
  Record.fromEntries(
    Array.map(args, (arg) => {
      const [name, ...rest] = String.split(arg, "=")
      return [name, Array.join(rest, "=")]
    })
  )

export const program = Effect.gen(function* () {
  const [path, ...values] = yield* (yield* Stdio.Stdio).args
  if (path === undefined) {
    return yield* listWorkflows
  }
  if (!Array.isReadonlyArrayNonEmpty(values)) {
    return yield* Effect.asVoid(describeWorkflow(path))
  }
  const outputs = yield* runWorkflow(path, parseValues(values))
  return yield* Console.log(
    "Outputs:",
    Formatter.format(
      Option.getOrElse(outputs, () => ({})),
      { space: 2 }
    )
  )
}).pipe(
  Effect.catchTags({
    // A path that is not a workflow file, before anything was sent.
    SchemaError: (error) => Console.error(error.message),
    WorkflowNotFound: (error) => Console.error(`${error.message}. Run this without arguments to list them.`),
    // Every problem with the workflow or the values, each with what to do.
    TemplateInvalid: (error) =>
      Effect.forEach(error.problems, (problem) => Console.error(`- ${WorkflowProblem.describe(problem)}`), {
        discard: true
      }),
    PromptValidationError: (error) =>
      Console.error(`ComfyUI rejected the workflow: ${ComfyError.formatValidationError(error)}`),
    RunFailed: (error) => Console.error(`Node ${error.nodeId ?? "?"} failed: ${error.message}`)
  })
)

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

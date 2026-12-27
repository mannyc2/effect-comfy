/**
 * `Graph.validate` against the classes `comfy codegen` writes for each recorded
 * ComfyUI: the prompts that ComfyUI ran pass, the ones it refused fail as it
 * said, and what it finds in every gallery template, as the editor converts it,
 * is in `__snapshots__/gallery-problems-<version>.txt`.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Option, Order, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { ApiWorkflow, NodeSpec, WorkflowProblem } from "../../src/workflow/index.ts"
import { generatedClasses } from "../graph/written.ts"
import * as Recording from "./Recording.ts"

const Workflow = Schema.Record(Schema.String, ApiWorkflow.ApiNode)

/** What `Graph.validate` finds wrong with a workflow, against the recording's classes. */
class Validator extends Context.Service<
  Validator,
  (workflow: typeof Workflow.Type) => ReadonlyArray<WorkflowProblem.WorkflowProblem>
>()("effect-comfy/test/Validator") {
  static readonly layer = Layer.effect(
    Validator,
    Effect.gen(function* () {
      const { objectInfo } = yield* Recording.Recording
      const definitions = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* objectInfo)
      const classes = yield* generatedClasses(NodeSpec.fromObjectInfo(definitions))
      return Validator.of((workflow) => Graph.validate(workflow, classes))
    })
  )
}

const decodeRefused = Schema.decodeUnknownEffect(Schema.Struct({ prompt: Workflow }))

// The prompt that a recorded exchange POSTed.
const promptOf = Effect.fnUntraced(function* (name: string) {
  const { http } = yield* Recording.Recording
  const { body } = Option.getOrElse(
    Array.findFirst(http, (exchange) => exchange.name === name),
    () => assert.fail(`no exchange ${name}`)
  ).request
  const { prompt } = yield* decodeRefused(
    body !== undefined && Recording.Body.guards.Json(body) ? body.value : undefined
  )
  return prompt
})

// A problem as one line of the report: its tag, so that a kind is easy to find, then its text.
const reported = (template: string, problem: WorkflowProblem.WorkflowProblem): string => {
  const { _tag: tag } = problem
  return `${template}: ${tag}: ${WorkflowProblem.describe(problem)}`
}

const decodeWorkflow = Schema.decodeUnknownResult(Workflow)

for (const version of Recording.recorded) {
  const Recorded = Validator.layer.pipe(
    Layer.provideMerge(Recording.layer(version)),
    Layer.provideMerge(NodeServices.layer)
  )

  layer(Recorded)(`Graph.validate and ComfyUI ${version}`, (recorded) => {
    recorded.effect("finds nothing wrong with the prompts ComfyUI ran", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const validate = yield* Validator
        for (const scenario of recording.manifest.scenarios) {
          const { prompts } = yield* recording.transcript(scenario)
          for (const [id, prompt] of Record.toEntries(prompts)) {
            assert.deepStrictEqual(
              validate(yield* Schema.decodeUnknownEffect(Workflow)(prompt)),
              [],
              `${scenario} ${id}`
            )
          }
        }
      })
    )

    recorded.effect.each<readonly [exchange: string, problems: ReadonlyArray<RegExp>]>([
      ["reject an unknown node class", [/^Node 1 is a .+, which the server does not have/]],
      [
        "reject a required input missing",
        [/^Node 1 \(SaveImage\) requires images, which it neither links nor gives a value/]
      ],
      [
        "reject a link to a node that is not there",
        [/^Node 1 \(SaveImage\)'s images is linked to node 99, which the workflow does not have/]
      ],
      [
        "reject values out of range or not among the choices",
        [
          /^Node 1 \(EmptyImage\)'s width is 0, below its minimum of 1/,
          /^Node 3 \(ColorTransfer\)'s method is "nope", which is not one of its choices/,
          // ComfyUI says nothing of this one: it expands an option only when it finds it.
          /^Node 3 \(ColorTransfer\)'s source_stats is "nope", which is not one of its options/
        ]
      ]
    ])("finds what ComfyUI refused: %s", ([exchange, problems]) =>
      Effect.gen(function* () {
        const validate = yield* Validator
        const found = Array.map(validate(yield* promptOf(exchange)), (problem) => WorkflowProblem.describe(problem))
        assert.strictEqual(found.length, problems.length)
        for (const [sentence, expected] of Array.zip(found, problems)) {
          assert.match(sentence, expected)
        }
      })
    )

    // The gallery's templates were made for servers with models, a GPU and
    // the editor's widgets in step, so the report holds what this server
    // or the classes cannot take:
    // - a choice that depends on the server's machine: the attention
    //   backends a CPU has;
    // - a node no output node reads from, which ComfyUI never checks;
    // - a widget's value given to the one after it (`randomize`, the mode
    //   of a seed's control widget, as a boolean), as the editor does when
    //   a template's widgets are out of step with the class.
    recorded.effect(
      "reports on every gallery template as the editor converts it",
      ({ expect }) =>
        Effect.gen(function* () {
          const validate = yield* Validator
          const templates = yield* (yield* Recording.Recording).templates
          const found = Array.flatMap(templates, ({ editor, name }) =>
            "output" in editor
              ? Result.match(decodeWorkflow(editor.output), {
                  // An entry the editor wrote without a class (`api_luma_photon_i2i`
                  // names a class this server lacks), which ComfyUI refuses first.
                  onFailure: () => [{ name, line: `${name}: not an API workflow` }],
                  onSuccess: (workflow) =>
                    Array.map(validate(workflow), (problem) => ({ name, line: reported(name, problem) }))
                })
              : []
          )
          const lines = Array.sort(
            Array.map(found, ({ line }) => line),
            Order.String
          )
          const faulty = Array.dedupe(Array.map(found, ({ name }) => name)).length
          const summary = `ComfyUI ${version}: ${templates.length} templates, ${faulty} with problems`
          yield* Effect.promise(() =>
            expect(Array.join([summary, "", ...lines, ""], "\n")).toMatchFileSnapshot(
              `./__snapshots__/gallery-problems-${version}.txt`
            )
          )
        }),
      { timeout: 120_000 }
    )
  })
}

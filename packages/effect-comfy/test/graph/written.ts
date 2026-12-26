/**
 * What the generators write, for the tests that read it: a class as the node
 * module holds it, and a workflow as code, with the workflow that code builds.
 */
import { Array, Effect, Record, Schema, String } from "effect"
import { GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, type NodeSpec } from "../../src/workflow/index.ts"

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** Each input of a class, by its name, as the node module writes it. */
export const inputsWritten = (spec: NodeSpec.NodeSpec): Record<string, string> =>
  Record.fromEntries(
    Array.map(
      Array.fromIterable(
        String.matchAll(NodeCodegen.generate({ [spec.classType]: spec }).source, /^ {4}(\S+): (Graph\..+?),?$/gmu)
      ),
      ([, name = "", code = ""]) => [name, code] as const
    )
  )

const graphModule = new URL("../../src/graph/index.ts", import.meta.url).href

const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

const decodeExports = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))
const decodeWorkflow = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

/** A workflow as code over the node module of `specs`, with the workflow and all else that it exports when Node runs it. */
export const asCode = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Specs,
  options: GraphCodegen.Options = {}
) {
  const generated = yield* GraphCodegen.generate(workflow, specs, {
    ...options,
    importFrom: graphModule,
    nodesFrom: dataUrl(NodeCodegen.generate(specs, { importFrom: graphModule }).source)
  })
  const exports = yield* Effect.promise(
    (): Promise<unknown> => import(/* @vite-ignore */ dataUrl(generated.source))
  ).pipe(
    Effect.flatMap((module) => decodeExports(module)),
    Effect.orDie
  )
  const built = yield* Effect.orDie(decodeWorkflow(exports[options.name ?? "workflow"]))
  return { ...generated, exports, workflow: built }
})

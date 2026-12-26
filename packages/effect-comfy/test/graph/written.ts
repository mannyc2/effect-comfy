/**
 * What the generators write, for the tests that read it: a class as the node
 * module holds it, and a workflow as code, with the workflow that code builds.
 */
import { Array, Effect, Option, Predicate, Record, Result, Schema, String } from "effect"
import { type Graph, GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, type NodeSpec } from "../../src/workflow/index.ts"

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** The declaration of one class in a node module, which has a blank line between them. */
export const declarationIn = (source: string, classType: string): string =>
  Option.getOrElse(
    Array.findFirst(String.split(source, "\n\n"), (declaration) =>
      String.includes(declaration, `.node("${classType}"`)
    ),
    () => ""
  )

/** A class as the node module declares it. */
export const classWritten = (spec: NodeSpec.NodeSpec): string =>
  declarationIn(NodeCodegen.generate({ [spec.classType]: spec }).source, spec.classType)

/** Each input of a class, by its name, as the node module writes it, on one line. */
export const inputsWritten = (spec: NodeSpec.NodeSpec): Record<string, string> =>
  Record.fromEntries(
    Array.map(
      Array.fromIterable(
        String.matchAll(classWritten(spec), /^ {4}(\S+|"[^"]*"): (Graph\.[^]+?),?$(?=\n {2}\}|\n {4}[^ }])/gmu)
      ),
      ([, name = "", code = ""]) => [name, String.replaceAll(code, /\n\s*/gu, " ")] as const
    )
  )

const graphModule = new URL("../../src/graph/index.ts", import.meta.url).href

const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

const decodeExports = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))

/** What a generated module exports when Node runs it: one that declares a name twice fails here as it would there. */
export const run = (source: string) =>
  Effect.promise((): Promise<unknown> => import(/* @vite-ignore */ dataUrl(source))).pipe(
    Effect.flatMap((module) => decodeExports(module)),
    Effect.orDie
  )

/** The node module of `specs`, for Node to run here. */
export const nodeModule = (specs: Specs) => NodeCodegen.generate(specs, { importFrom: graphModule }).source

const isNodeClass = Schema.is(
  Schema.declare(
    (value: unknown): value is Graph.Node =>
      Predicate.hasProperty(value, "classType") &&
      Predicate.hasProperty(value, "inputs") &&
      Predicate.hasProperty(value, "outputs")
  )
)

/** The classes of the node module, by the names that it exports them under. */
export const generatedClasses = (specs: Specs) =>
  Effect.map(run(nodeModule(specs)), (exports) =>
    Record.filterMap(exports, (value) => (isNodeClass(value) ? Result.succeed(value) : Result.failVoid))
  )

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

/** A workflow of the API format as its nodes. */
export const workflowOf = (workflow: unknown) => Effect.orDie(decodeWorkflow(workflow))

/** A workflow as code over the node module of `specs`, with the workflow and all else that it exports when Node runs it. */
export const asCode = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Specs,
  options: GraphCodegen.Options = {}
) {
  const generated = yield* GraphCodegen.generate(workflow, specs, {
    ...options,
    importFrom: graphModule,
    nodesFrom: dataUrl(nodeModule(specs))
  })
  const exports = yield* run(generated.source)
  const built = yield* workflowOf(exports[options.name ?? "workflow"])
  return { ...generated, exports, workflow: built }
})

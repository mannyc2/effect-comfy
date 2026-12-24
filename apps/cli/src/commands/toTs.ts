/**
 * `comfy to-ts <workflow>`: writes a workflow as a TypeScript module that
 * builds it with `Graph`, against the node module `comfy codegen` writes, and
 * prints it or writes it to `--out`. A workflow in the editor's format is
 * converted to the API format first, as `comfy convert` does. With
 * `--object-info` the node classes come from a saved node list, so no ComfyUI
 * needs to be running.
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
  type Scope,
  String
} from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import type { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { GraphCodegen } from "effect-comfy/graph"
import { ApiWorkflow, EditorWorkflow, NodeSpec, type PngMetadata } from "effect-comfy/workflow"
import { nodeClasses } from "../internal/nodeClasses.ts"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { readWorkflowFile } from "../internal/workflows.ts"

const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

const InvalidWorkflowJson = Schema.fromJsonString(Schema.toCodecJson(GraphCodegen.InvalidWorkflow), { space: 2 })

const isInvalidWorkflow = Schema.is(GraphCodegen.InvalidWorkflow)

// Printed as JSON, the way a declared error is, with every problem in it.
const printInvalid = (error: GraphCodegen.InvalidWorkflow) =>
  Schema.encodeEffect(InvalidWorkflowJson)(error).pipe(
    Effect.flatMap((json) => Console.error(json)),
    Effect.andThen(Effect.fail(new RpcCli.ProcedureFailed({ tag: "to-ts" })))
  )

/**
 * The workflow in the API format, and the classes it uses: from `saved`, or
 * asked of the server through `client`. A workflow in the editor's format is
 * converted with them, which fails with `ConversionFailed` when one is
 * missing; in the API format, a missing class leaves its node unchecked.
 */
const readWorkflow = Effect.fnUntraced(function* <E, R, EH, RH>(
  workflow: unknown,
  saved: Option.Option<NodeSpec.ObjectInfo>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
) {
  if (EditorWorkflow.isEditorFormat(workflow)) {
    const editor = yield* EditorWorkflow.decode(workflow)
    const specs = NodeSpec.fromObjectInfo(yield* nodeClasses(EditorWorkflow.classTypes(editor), saved, client, headers))
    return { api: yield* EditorWorkflow.toApi(editor, specs), specs }
  }
  const api = yield* decodeApi(workflow)
  const classTypes = Array.dedupe(Array.map(Record.values(api), (node) => node.class_type))
  return { api, specs: NodeSpec.fromObjectInfo(yield* nodeClasses(classTypes, saved, client, headers)) }
})

/**
 * The command, which builds `client` only to ask the server for node classes,
 * in a scope that closes once it has them. A workflow that cannot be written
 * as code, and a declared error (`ConversionFailed`, or the server failing to
 * answer), are printed as JSON.
 */
export const toTs = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "to-ts",
  PngMetadata.InvalidPng | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Path.Path | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "to-ts",
    {
      workflow: Argument.File("workflow", { mustExist: true }).pipe(
        Argument.withDescription("A workflow file: the API format, the editor's format, or a PNG that ComfyUI saved")
      ),
      objectInfo: objectInfoFlag,
      nodes: Flag.String("nodes").pipe(
        Flag.withDescription("Where the code imports the node module comfy codegen wrote, as an import names it"),
        Flag.withDefault("./nodes.ts")
      ),
      importFrom: Flag.String("import").pipe(
        Flag.withDescription("Where the code imports Graph from"),
        Flag.withDefault("effect-comfy/graph")
      ),
      omitDefaults: Flag.Boolean("omit-defaults").pipe(
        Flag.withDescription(
          "Leave out every value equal to its default: shorter code, whose workflow holds every default"
        ),
        Flag.withDefault(false)
      ),
      out: Flag.File("out").pipe(
        Flag.withDescription("Write the TypeScript to this file instead of printing it"),
        Flag.optional
      )
    },
    Effect.fnUntraced(
      function* (input) {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { api, specs } = yield* readWorkflow(
          yield* readWorkflowFile(input.workflow),
          input.objectInfo,
          client,
          headers
        )
        const { source, unchecked } = yield* GraphCodegen.generate(api, specs, {
          importFrom: input.importFrom,
          nodesFrom: input.nodes,
          omitDefaults: input.omitDefaults
        })
        yield* Effect.forEach(
          unchecked,
          ({ nodeId, classType, reason }) =>
            Console.error(`node ${nodeId} (${classType}) is written with graph.node, unchecked: ${reason}`),
          { discard: true }
        )
        if (Option.isNone(input.out)) {
          return yield* Console.log(String.trimEnd(source))
        }
        yield* fs.makeDirectory(path.dirname(input.out.value), { recursive: true })
        yield* fs.writeFileString(input.out.value, source)
        return yield* Console.error(`wrote ${Record.size(api)} nodes to ${input.out.value}`)
      },
      Effect.catchIf(
        (error) => isInvalidWorkflow(error),
        (error) => printInvalid(error)
      ),
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "to-ts")
      )
    )
  ).pipe(
    Command.withDescription("Write a workflow as TypeScript that builds it with Graph, against comfy codegen's nodes.")
  )

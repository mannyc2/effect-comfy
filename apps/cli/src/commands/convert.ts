/**
 * `comfy convert <workflow>`: converts a workflow saved from ComfyUI's editor
 * to the API format, and prints it or writes it to `--out`. With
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
  type Scope
} from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import type { ComfyClient } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import type { Unusable } from "../internal/unusable.ts"
import { readWorkflowFile } from "../internal/workflows.ts"

const WorkflowJson = Schema.fromJsonString(Schema.Unknown, { space: 2 })

/**
 * Converts an editor-format workflow with the classes in `saved`, or without
 * a saved node list with just the classes it uses, asked of the server
 * through `client`; a class the server lacks comes back empty, and `toApi`
 * reports it.
 */
const toApi = Effect.fnUntraced(function* <E, R, EH, RH>(
  workflow: unknown,
  saved: Option.Option<NodeSpec.ObjectInfo>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
) {
  // Decoding fails with `ConversionFailed` when this is not an editor-format
  // workflow after all.
  const editor = yield* EditorWorkflow.decode(workflow)
  const definitions = yield* Option.match(saved, {
    onSome: (all) => Effect.succeed(all),
    onNone: () => {
      const fetchDefinitions = Effect.scoped(
        Effect.flatMap(client, (comfy) =>
          Effect.map(
            Effect.forEach(EditorWorkflow.classTypes(editor), (nodeClass) => comfy("GetObjectInfo", { nodeClass }), {
              concurrency: 4
            }),
            (found) => Record.fromEntries(Array.flatMap(found, (classes) => Record.toEntries(classes)))
          )
        )
      )
      return headers === undefined
        ? fetchDefinitions
        : Effect.provideServiceEffect(fetchDefinitions, RpcClient.CurrentHeaders, headers)
    }
  })
  return yield* EditorWorkflow.toApi(editor, NodeSpec.fromObjectInfo(definitions))
})

/**
 * The command, which builds `client` only to ask the server for node classes,
 * in a scope that closes once it has them. A declared error
 * (`ConversionFailed`, or the server failing to answer) is printed as JSON.
 */
export const convert = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "convert",
  Unusable | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Path.Path | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "convert",
    {
      workflow: Argument.File("workflow", { mustExist: true }).pipe(
        Argument.withDescription("A workflow file in the editor's format (or the API format, printed as it is)")
      ),
      objectInfo: objectInfoFlag,
      out: Flag.File("out").pipe(
        Flag.withDescription("Write the API-format workflow to this file instead of printing it"),
        Flag.optional
      )
    },
    Effect.fnUntraced(
      function* (input) {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workflow = yield* readWorkflowFile(input.workflow)
        const api = EditorWorkflow.isEditorFormat(workflow)
          ? yield* toApi(workflow, input.objectInfo, client, headers)
          : workflow
        const json = yield* Schema.encodeEffect(WorkflowJson)(api)
        if (Option.isNone(input.out)) {
          return yield* Console.log(json)
        }
        yield* fs.makeDirectory(path.dirname(input.out.value), { recursive: true })
        yield* fs.writeFileString(input.out.value, json)
        return yield* Console.error(`wrote ${Record.size(api)} nodes to ${input.out.value}`)
      },
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "convert")
      )
    )
  ).pipe(Command.withDescription("Convert a workflow from the editor's format to the API format."))

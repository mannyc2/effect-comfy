/**
 * `comfy codegen --out <file>`: writes the server's node classes as a module
 * of functions that make nodes; `--check` fails when the file is out of date. With
 * `--object-info` the classes come from a saved node list, so no ComfyUI needs
 * to be running.
 *
 * `--classes` and `--from-workflows` name the classes to write, and the
 * server is asked for each of them alone rather than for its whole node list;
 * `--module` then keeps those of the modules it names.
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
  type Schema,
  type Scope,
  String
} from "effect"
import { Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import type { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { NodeCodegen } from "effect-comfy/graph"
import { EditorWorkflow, NodeSpec, Workflow } from "effect-comfy/workflow"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { about, type Unusable } from "../internal/unusable.ts"
import { readWorkflowFile } from "../internal/workflows.ts"

// The library's errors say to generate the file again; the CLI says how.
const reportStale = Effect.fnUntraced(function* (error: NodeCodegen.Outdated | NodeCodegen.Unreadable) {
  yield* Console.error(error.message)
  yield* Console.error(`run comfy codegen without --check to write ${error.file} again`)
  return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
})

const reportMissing = Effect.fnUntraced(function* (error: NodeCodegen.MissingNodeClasses) {
  yield* Console.error(error.message)
  yield* Console.error("leave them out of --classes and --from-workflows, or generate from a server that has them")
  yield* Console.error("if one is installed, ComfyUI's log says why it does not work")
  return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
})

// `--classes a,b --classes c`: each name once, around any spaces.
const classNames = (given: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(
    Array.flatMap(given, (each) => Array.map(String.split(each, ","), (name) => String.trim(name))),
    (name) => String.isNonEmpty(name)
  )

// The classes a workflow file uses: every node's in the API format; in the
// editor's, those of its nodes and subgraphs, but the editor-only classes,
// which the editor replaces and never queues.
const workflowClasses = Effect.fnUntraced(function* (file: string) {
  const workflow = yield* readWorkflowFile(file)
  return Array.difference(
    Workflow.classTypes(workflow),
    Workflow.isEditor(workflow) ? Record.keys(yield* EditorWorkflow.VirtualNodes) : []
  )
})

/**
 * The command, which builds `client` only to ask the server for its node
 * classes, in a scope that closes once it has them. A declared error is
 * printed as JSON.
 */
export const codegen = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "codegen",
  Unusable | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Path.Path | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "codegen",
    {
      out: Flag.File("out").pipe(Flag.withDescription("The TypeScript file to write, or with --check to compare")),
      check: Flag.Boolean("check").pipe(
        Flag.withDescription("Write nothing; fail if the node classes no longer match the file"),
        Flag.withDefault(false)
      ),
      classes: Flag.String("classes").pipe(
        Flag.withDescription(
          "Only these node classes, comma separated, such as KSampler,SaveImage; repeat for more. The server is asked for each alone"
        ),
        Flag.atLeast(0)
      ),
      fromWorkflows: Flag.File("from-workflows", { mustExist: true }).pipe(
        Flag.withDescription(
          "Only the node classes this workflow uses: JSON in either format, or a PNG that ComfyUI saved; repeat for more"
        ),
        Flag.atLeast(0)
      ),
      module: Flag.String("module").pipe(
        Flag.withDescription(
          "Only the classes of this Python module or custom node, such as nodes, comfy_extras or comfyui-kjnodes; repeat for more"
        ),
        Flag.atLeast(0)
      ),
      importFrom: Flag.String("import").pipe(
        Flag.withDescription("Where the file imports Graph from"),
        Flag.withDefault("effect-comfy/graph")
      ),
      objectInfo: objectInfoFlag
    },
    Effect.fnUntraced(
      function* (input) {
        const picked =
          Array.isReadonlyArrayNonEmpty(input.classes) || Array.isReadonlyArrayNonEmpty(input.fromWorkflows)
        const wanted = [
          ...classNames(input.classes),
          ...Array.flatten(yield* Effect.forEach(input.fromWorkflows, (file) => workflowClasses(file)))
        ]
        if (picked && Array.isReadonlyArrayEmpty(wanted)) {
          yield* Console.error("--classes and --from-workflows name no node class")
          return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
        }
        const fromServer = Effect.scoped(
          Effect.gen(function* () {
            const comfy = yield* client
            const specs = picked
              ? yield* Effect.catchTag(
                  NodeCodegen.fetchClasses(wanted, (nodeClass) => comfy("GetObjectInfo", { nodeClass })),
                  "MissingNodeClasses",
                  (error) => reportMissing(error)
                )
              : NodeSpec.fromObjectInfo(yield* comfy("GetObjectInfo", {}))
            // Only a file that is written records the version. A host of
            // several backends has none of its own to give.
            const comfyui = input.check ? undefined : (yield* comfy("GetSystemStats")).system.comfyui_version
            return { specs, comfyui }
          })
        )
        // A saved node list does not say which ComfyUI it came from, so the
        // file records no version.
        const { specs, comfyui } = yield* Option.match(input.objectInfo, {
          onSome: (saved) =>
            Effect.map(
              picked
                ? Effect.catchTag(
                    NodeCodegen.selectClasses(NodeSpec.fromObjectInfo(saved), wanted),
                    "MissingNodeClasses",
                    (error) => reportMissing(error)
                  )
                : Effect.succeed(NodeSpec.fromObjectInfo(saved)),
              (all) => ({ specs: all, comfyui: undefined })
            ),
          onNone: () =>
            headers === undefined
              ? fromServer
              : Effect.provideServiceEffect(fromServer, RpcClient.CurrentHeaders, headers)
        })
        const selected = NodeCodegen.selectModules(specs, input.module)
        const without = Array.filter(input.module, (name) =>
          Record.isEmptyRecord(NodeCodegen.selectModules(specs, [name]))
        )
        // Of classes someone named, one of several modules may have none. A file
        // without any class would replace one that works.
        if (Record.isEmptyRecord(selected) || (!picked && Array.isReadonlyArrayNonEmpty(without))) {
          yield* Console.error(
            Array.isReadonlyArrayEmpty(without)
              ? "the node list has no node class"
              : `--module ${Array.join(without, ", ")}: none of the ${
                  picked ? "node classes asked for" : `${Record.size(specs)} node classes`
                } is in it`
          )
          return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
        }
        const classes = Record.size(selected)
        if (!input.check) {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const sync = NodeCodegen.sync(input.out, selected, {
            importFrom: input.importFrom,
            ...(comfyui === undefined ? {} : { comfyui })
          })
          const written = yield* about(input.out)(
            Effect.andThen(fs.makeDirectory(path.dirname(input.out), { recursive: true }), sync)
          )
          return yield* Console.error(
            written
              ? `wrote ${classes} node classes to ${input.out}`
              : `${input.out} already holds the ${classes} node classes`
          )
        }
        yield* Effect.catchTag(NodeCodegen.check(input.out, selected), ["Outdated", "Unreadable"], (error) =>
          reportStale(error)
        )
        const source = Option.match(input.objectInfo, {
          onSome: () => `the ${classes} node classes in the saved node list`,
          onNone: () => `the server's ${classes} node classes`
        })
        return yield* Console.error(`${input.out} matches ${source}`)
      },
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "codegen")
      )
    )
  ).pipe(Command.withDescription("Write the server's node classes as TypeScript functions, to write workflows with."))

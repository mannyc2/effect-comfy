/**
 * `comfy codegen --out <file>`: writes the server's node classes as a module
 * of `Graph` nodes; `--check` fails when the file is out of date. With
 * `--object-info` the classes come from a saved node list, so no ComfyUI needs
 * to be running.
 */
import { Console, Effect, FileSystem, Option, type PlatformError, Record, type Schema, type Scope } from "effect"
import { Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import type { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { NodeCodegen } from "effect-comfy/graph"
import { NodeSpec } from "effect-comfy/workflow"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"

// The library's errors say to generate the file again; the CLI says how.
const reportStale = Effect.fnUntraced(function* (error: NodeCodegen.Outdated | NodeCodegen.Unreadable) {
  yield* Console.error(error.message)
  yield* Console.error(`run comfy codegen without --check to write ${error.file} again`)
  return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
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
  Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "codegen",
    {
      out: Flag.File("out").pipe(Flag.withDescription("The TypeScript file to write, or with --check to compare")),
      check: Flag.Boolean("check").pipe(
        Flag.withDescription("Write nothing; fail if the node classes no longer match the file"),
        Flag.withDefault(false)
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
        const fs = yield* FileSystem.FileSystem
        // A saved node list does not say which ComfyUI it came from, so the
        // file records no version.
        const { definitions, comfyui_version } = yield* Option.match(input.objectInfo, {
          onSome: (saved) => Effect.succeed({ definitions: saved, comfyui_version: undefined }),
          onNone: () => {
            const fetchFromServer = Effect.scoped(
              Effect.gen(function* () {
                const comfy = yield* client
                const all = yield* comfy("GetObjectInfo", {})
                const stats = yield* comfy("GetSystemStats", undefined)
                return { definitions: all, comfyui_version: stats.system.comfyui_version }
              })
            )
            return headers === undefined
              ? fetchFromServer
              : Effect.provideServiceEffect(fetchFromServer, RpcClient.CurrentHeaders, headers)
          }
        })
        const generated = NodeCodegen.generate(
          NodeCodegen.selectModules(NodeSpec.fromObjectInfo(definitions), input.module),
          {
            importFrom: input.importFrom,
            ...(comfyui_version === undefined ? {} : { comfyui: comfyui_version })
          }
        )
        const classes = Record.size(generated.hashes)
        if (!input.check) {
          yield* fs.writeFileString(input.out, generated.source)
          return yield* Console.error(`wrote ${classes} node classes to ${input.out}`)
        }
        const recorded = NodeCodegen.recordedHashes(yield* fs.readFileString(input.out))
        if (Option.isNone(recorded)) {
          return yield* reportStale(new NodeCodegen.Unreadable({ file: input.out }))
        }
        const changes = NodeCodegen.drift(recorded.value, generated.hashes)
        if (!NodeCodegen.isUpToDate(changes)) {
          return yield* reportStale(new NodeCodegen.Outdated({ file: input.out, ...changes }))
        }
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
  ).pipe(Command.withDescription("Write the server's node classes as TypeScript, for Graph.build."))

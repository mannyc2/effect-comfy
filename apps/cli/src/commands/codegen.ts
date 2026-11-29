/**
 * `comfy codegen --out <file>`: writes the server's node classes as a module
 * of `Graph` nodes; `--check` fails when the file is out of date.
 */
import { Console, Effect, FileSystem, Option, type PlatformError, Record, type Schema } from "effect"
import type { RpcClientError } from "effect/rpc"
import { Command, Flag } from "effect/cli"
import { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { NodeCodegen } from "effect-comfy/graph"
import { NodeSpec } from "effect-comfy/workflow"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"

/** The command. A declared error is printed as JSON. */
export const codegen: Subcommand<
  "codegen",
  Schema.SchemaError | PlatformError.PlatformError | RpcClientError.RpcClientError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem
> = Command.make(
  "codegen",
  {
    out: Flag.File("out").pipe(Flag.withDescription("The TypeScript file to write, or with --check to compare")),
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Write nothing; fail if the server's node classes no longer match the file"),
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
    )
  },
  Effect.fnUntraced(
    function* (input) {
      const comfy = yield* ComfyClient.ComfyClient
      const fs = yield* FileSystem.FileSystem
      const definitions = yield* comfy("GetObjectInfo", {})
      const { comfyui_version } = (yield* comfy("GetSystemStats", undefined)).system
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
      const changes = NodeCodegen.drift(
        Option.getOrElse(recorded, () => ({})),
        generated.hashes
      )
      if (!NodeCodegen.isUpToDate(changes)) {
        const outdated = new NodeCodegen.Outdated({ file: input.out, ...changes })
        yield* Console.error(outdated.message)
        return yield* new RpcCli.ProcedureFailed({ tag: "codegen" })
      }
      return yield* Console.error(`${input.out} matches the server's ${classes} node classes`)
    },
    Effect.catchIf(
      (error) => isDeclared(error),
      (error) => printDeclared(error, "codegen")
    )
  )
).pipe(Command.withDescription("Write the server's node classes as TypeScript, for Graph.build."))

/**
 * `comfy models --out <file>.d.ts`: writes the names of the server's model
 * files as a declaration file, from which the editor suggests them where a
 * loader takes one. With `--object-info` they come from a saved node list, so
 * no ComfyUI needs to be running.
 *
 * The names may be private, so the file is for one checkout: the command has
 * git ignore it before it writes a name, and refuses to write over a file that
 * git tracks.
 */
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  type Schema,
  type Scope,
  String
} from "effect"
import { Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { RpcClient } from "effect/rpc"
import type { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { ModelCodegen } from "effect-comfy/graph"
import { NodeSpec } from "effect-comfy/workflow"
import { ignore, isTracked } from "../internal/gitIgnore.ts"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { about, type Unusable } from "../internal/unusable.ts"
import { writeOut } from "../internal/writeOut.ts"

/**
 * The command, which builds `client` only to ask the server for its node
 * classes, in a scope that closes once it has them. A declared error is printed
 * as JSON.
 */
export const models = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "models",
  Unusable | Schema.SchemaError | PlatformError.PlatformError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "models",
    {
      out: Flag.File("out").pipe(
        Flag.withDescription(
          "The .d.ts file to write, in a folder your tsconfig.json includes, such as src/models.d.ts"
        ),
        // Of a `.ts` file, a build would write the names beside the program's.
        Flag.filter(
          (file) => String.endsWith(file, ".d.ts"),
          () => "a .d.ts file"
        )
      ),
      objectInfo: objectInfoFlag
    },
    Effect.fnUntraced(
      function* (input) {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const fromServer = Effect.scoped(Effect.flatMap(client, (comfy) => comfy("GetObjectInfo", {})))
        const objectInfo = yield* Option.match(input.objectInfo, {
          onSome: (saved) => Effect.succeed(saved),
          onNone: () =>
            headers === undefined
              ? fromServer
              : Effect.provideServiceEffect(fromServer, RpcClient.CurrentHeaders, headers)
        })
        const { classTypes, source } = ModelCodegen.generate(NodeSpec.fromObjectInfo(objectInfo))
        yield* about(input.out)(fs.makeDirectory(path.dirname(input.out), { recursive: true }))
        if (yield* isTracked(input.out)) {
          yield* Console.error(
            `git tracks ${input.out}, so the next commit would hold the names of your models. ` +
              `Write another file, or run git rm --cached ${input.out} first.`
          )
          return yield* new RpcCli.ProcedureFailed({ tag: "models" })
        }
        const ignores = yield* ignore(input.out)
        if (Option.isSome(ignores)) {
          yield* Console.error(`added ${path.basename(input.out)} to ${ignores.value}, to keep the names out of git`)
        }
        yield* writeOut(input.out, source)
        return yield* Console.error(
          Array.isReadonlyArrayNonEmpty(classTypes)
            ? `wrote the model names of ${classTypes.length} node classes to ${input.out}`
            : `wrote ${input.out}, which has no names: the server lists no model files`
        )
      },
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "models")
      )
    )
  ).pipe(Command.withDescription("Write the server's model names for your editor to suggest, in a file git ignores."))

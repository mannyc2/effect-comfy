/**
 * What every TypeScript content mapper needs: the program that TypeScript (7.1
 * or later) runs to get code for files it cannot read itself. A package names
 * its program as `typescript.contentMapper` in `package.json`, and a project
 * names the package under `contentMappers` in `tsconfig.json`.
 *
 * Nothing here knows ComfyUI. `layer` speaks the protocol over stdin and
 * stdout, reports wrong options where the project wrote them, and lets go of
 * what a project holds when TypeScript closes it. A mapper says what its options
 * are and how to open a project. The one message `layer` leaves out is the first,
 * `initialize`, which `contentMapperStart.ts` answers before this is loaded.
 * TypeScript describes the protocol in `schemas/contentmapper.schema.json`, in
 * its npm package.
 *
 * It has only what a mapper that writes all of its code itself needs. One that
 * keeps parts of the file it is given also answers `transform` with `mappings`,
 * which tell an editor what came from where, and with `diagnostics`.
 */
import {
  Array,
  Bytes,
  Effect,
  Exit,
  HashMap,
  Layer,
  Option,
  Predicate,
  Ref,
  Result,
  Schema,
  SchemaIssue,
  Scope,
  type Stdio
} from "effect"
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc"
import { firstMessage, framed } from "./contentMapperStart.ts"

// -----------------------------------------------------------------------------
// Mappers
// -----------------------------------------------------------------------------

/** A project TypeScript opens: the mapper's options in its `tsconfig.json`, and its compiler options. */
export interface Project<Options> {
  readonly options: Options
  readonly compilerOptions: Readonly<Record<string, unknown>>
}

/** A file to give code for. */
export interface SourceFile {
  readonly fileName: string
  readonly content: string
}

/** What a mapper does for a project while it is open. */
export interface Mapping {
  /** Another text, never empty, whenever `transform` would give other code: it has TypeScript ask again. */
  readonly identity: string
  /** Absolute paths. When one changes, TypeScript closes the project and opens it again. */
  readonly watchedFiles: ReadonlyArray<string>
  /** The TypeScript to read in place of the file. */
  readonly transform: (file: SourceFile) => Effect.Effect<string>
}

/** Code that adds nothing to a project. */
export const emptyModule = "export {}\n"

/** The mapping that adds nothing to a project. */
export const nothing: Mapping = {
  identity: "nothing",
  watchedFiles: [],
  transform: () => Effect.succeed(emptyModule)
}

export interface ContentMapper<Options, R> {
  /** The mapper's `options` in `tsconfig.json`: `{}` for a project that gives none. */
  readonly options: Schema.Decoder<Options>
  /**
   * What this acquires is released when TypeScript closes the project. An
   * editor waits for it, with no time limit, so it has to end soon.
   */
  readonly openProject: (project: Project<Options>) => Effect.Effect<Mapping, never, R>
}

// -----------------------------------------------------------------------------
// The protocol
// -----------------------------------------------------------------------------

const Protocol = RpcGroup.make(
  Rpc.make("openProject", {
    payload: {
      projectHandle: Schema.String,
      options: Schema.optional(Schema.Unknown),
      compilerOptions: Schema.Record(Schema.String, Schema.Unknown)
    },
    success: Schema.Struct({
      configIdentity: Schema.String,
      watchedFiles: Schema.Array(Schema.String),
      optionDiagnostics: Schema.Array(
        Schema.Struct({
          path: Schema.Array(Schema.Union([Schema.String, Schema.Finite])),
          messageText: Schema.String,
          code: Schema.Int
        })
      )
    })
  }),
  Rpc.make("transform", {
    payload: { projectHandle: Schema.String, fileName: Schema.String, content: Schema.String },
    success: Schema.Struct({ text: Schema.String, extension: Schema.Literal(".ts") })
  }),
  // `null` and not nothing: JSON would leave out an `undefined` result, and TypeScript refuses an answer without one.
  Rpc.make("closeProject", { payload: { projectHandle: Schema.String }, success: Schema.Null })
)

const jsonRpc = RpcSerialization.jsonRpc({ controlMessages: false })

/** JSON-RPC framed as in the Language Server Protocol, which Effect has no serialization for. */
export const serialization = RpcSerialization.RpcSerialization.of({
  ...jsonRpc,
  includesFraming: true,
  makeUnsafe: (options) => {
    const parser = jsonRpc.makeUnsafe(options)
    let received = new Uint8Array()
    return {
      decode: (chunk) => {
        received = Bytes.concat([received, Buffer.from(chunk)])
        const decoded: Array<unknown> = []
        let next = firstMessage(received)
        while (next !== undefined) {
          const [message, rest] = next
          received = Bytes.concat([rest])
          decoded.push(...parser.decode(message))
          next = firstMessage(received)
        }
        return decoded
      },
      encode: (response) => {
        const json = parser.encode(response)
        return json === undefined ? undefined : framed(json)
      }
    }
  }
})

// -----------------------------------------------------------------------------
// Serving
// -----------------------------------------------------------------------------

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1()

// What is wrong with a project's options, each at its path in them.
const optionDiagnostics = ({ issue }: Schema.SchemaError) =>
  Array.map(issuesOf(issue).issues, ({ message, path }) => ({
    path: Array.filter(path ?? [], (key) => Predicate.isString(key) || Predicate.isNumber(key)),
    messageText: message,
    // TypeScript asks for a number, to show after the source: `comfy1`.
    code: 1
  }))

const handlers = <Options, R>(mapper: ContentMapper<Options, R>) =>
  Protocol.toLayer(
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      // The open projects, by the handle TypeScript gave each.
      const projects = yield* Ref.make(
        HashMap.empty<string, { readonly mapping: Mapping; readonly scope: Scope.Closeable }>()
      )
      // Without `reportInput`, which would have TypeScript print a password or a token that was put there.
      const decodeOptions = Schema.decodeUnknownResult(mapper.options, { errors: "all", onExcessProperty: "error" })

      return Protocol.of({
        openProject: Effect.fnUntraced(function* ({ compilerOptions, options, projectHandle }) {
          const projectScope = yield* Scope.fork(scope)
          const decoded = decodeOptions(options ?? {})
          const mapping = yield* Result.match(decoded, {
            onFailure: () => Effect.succeed(nothing),
            onSuccess: (valid) => mapper.openProject({ options: valid, compilerOptions })
          }).pipe(Scope.provide(projectScope))
          yield* Ref.update(projects, (open) => HashMap.set(open, projectHandle, { mapping, scope: projectScope }))
          return {
            configIdentity: mapping.identity,
            watchedFiles: mapping.watchedFiles,
            optionDiagnostics: Result.match(decoded, {
              onFailure: (error) => optionDiagnostics(error),
              onSuccess: () => []
            })
          }
        }),
        // TypeScript opens a project before it asks for the code of its files.
        transform: Effect.fnUntraced(function* ({ content, fileName, projectHandle }) {
          const { mapping } = yield* Effect.orDie(
            Effect.fromOption(HashMap.get(yield* Ref.get(projects), projectHandle))
          )
          return { text: yield* mapping.transform({ content, fileName }), extension: ".ts" as const }
        }),
        closeProject: Effect.fnUntraced(function* ({ projectHandle }) {
          const open = yield* Ref.getAndUpdate(projects, (all) => HashMap.remove(all, projectHandle))
          yield* Option.match(HashMap.get(open, projectHandle), {
            onNone: () => Effect.void,
            onSome: (project) => Scope.close(project.scope, Exit.void)
          })
          return null
        })
      })
    })
  )

/** Answers TypeScript over `Stdio`. Once stdin ends, as when TypeScript is gone, it ends the program that launched it. */
export const layer = <Options, R>(
  mapper: ContentMapper<Options, R>
): Layer.Layer<never, never, Stdio.Stdio | Exclude<R, Scope.Scope>> =>
  // A mapper that breaks on one request answers that one with an error, and goes on.
  RpcServer.layer(Protocol, { disableFatalDefects: true }).pipe(
    Layer.provide(handlers(mapper)),
    // Not in one array with the layer above: layers in an array are built by fibers of their own, and the
    // end of stdin interrupts the fiber that built this one, which has to be the program's.
    Layer.provide(RpcServer.layerProtocolStdio({ onStdinEnd: "interrupt" })),
    Layer.provide(Layer.succeed(RpcSerialization.RpcSerialization, serialization))
  )

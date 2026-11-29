/**
 * Derives a CLI from an RPC group: one subcommand per procedure, one flag per
 * payload field.
 *
 * - Command names are the procedure tags in kebab case (`GetSystemStats` becomes
 *   `get-system-stats`), and their help text is the `OpenRpc.Description`
 *   annotation.
 * - A field whose type is a string, number, boolean or literal takes its value
 *   as a plain string (`--max-items 10`). Any other field takes JSON
 *   (`--workflow '{"3": {...}}'`). Values are decoded with the procedure's own
 *   payload schema, so the CLI rejects what the server would reject.
 * - The result is printed as JSON; a streaming procedure prints one JSON line
 *   per element. A declared error is printed as JSON to stderr and fails the
 *   command.
 *
 * The CLI calls procedures through any flat client for the group, so the same
 * commands can run the handlers in-process or talk to a remote host.
 *
 * @since 0.0.0
 */
import { Array, Console, Effect, Option, pipe, Schema, SchemaAST, Stream, String } from "effect"
import { Command, Flag } from "effect/cli"
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { type Call, callStream, type Codec, erase, type Procedure, procedures } from "./internal/erasedRpc.ts"

/**
 * A procedure answered with one of its declared errors. The error itself has
 * already been printed to stderr.
 *
 * @since 0.0.0
 * @category errors
 */
export class ProcedureFailed extends Schema.TaggedError<ProcedureFailed, { readonly brand: unique symbol }>()(
  "ProcedureFailed",
  { tag: Schema.String }
) {}

/**
 * A flag was missing or its value could not be decoded with the procedure's
 * payload schema.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidFlag extends Schema.TaggedError<InvalidFlag, { readonly brand: unique symbol }>()("InvalidFlag", {
  flag: Schema.String,
  message: Schema.String
}) {}

/**
 * @since 0.0.0
 * @category utils
 */
export const kebabCase = (name: string): string =>
  pipe(name, String.replace(/([a-z0-9])([A-Z])/g, "$1-$2"), String.replace(/[_\s]+/g, "-"), String.toLowerCase)

const isPlainLeaf = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isString(ast) ||
  SchemaAST.isNumber(ast) ||
  SchemaAST.isBoolean(ast) ||
  SchemaAST.isLiteral(ast) ||
  SchemaAST.isEnum(ast) ||
  SchemaAST.isTemplateLiteral(ast) ||
  (SchemaAST.isUnion(ast) && Array.every(ast.types, isPlainLeaf))

const fieldDecoder = (field: Codec): ((input: string) => Effect.Effect<unknown, Schema.SchemaError>) =>
  isPlainLeaf(field.ast)
    ? Schema.decodeUnknownEffect(Schema.toCodecStringTree(field))
    : Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(field)))

const jsonEncoder = (
  schema: Codec,
  space: number | undefined
): ((value: unknown) => Effect.Effect<string, Schema.SchemaError>) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema), { space }))

const procedureCommand = (call: Call, procedure: Procedure) => {
  const fields = procedure.fields ?? []
  const flags: Record<string, Flag.Flag<Option.Option<string>>> = {}
  for (const field of fields) {
    flags[field.name] = Flag.String(kebabCase(field.name)).pipe(
      Flag.withDescription(isPlainLeaf(field.schema.ast) ? field.name : `${field.name} (JSON)`),
      Flag.optional
    )
  }
  const encodeSuccess = jsonEncoder(procedure.success, procedure.stream ? undefined : 2)
  const encodeError = jsonEncoder(procedure.error, 2)
  const isDeclaredError = Schema.is(procedure.error)

  const command = Command.make(
    kebabCase(procedure.tag),
    flags,
    Effect.fnUntraced(function* (input) {
      const payload: Record<string, unknown> = {}
      for (const field of fields) {
        const raw = input[field.name] ?? Option.none()
        if (Option.isNone(raw)) {
          if (!field.optional) {
            return yield* new InvalidFlag({ flag: kebabCase(field.name), message: "is required" })
          }
          continue
        }
        payload[field.name] = yield* fieldDecoder(field.schema)(raw.value).pipe(
          Effect.mapError((error) => new InvalidFlag({ flag: kebabCase(field.name), message: error.message }))
        )
      }
      return yield* callStream(call, procedure.tag, procedure.fields === undefined ? undefined : payload).pipe(
        Stream.runForEach((value) => Effect.flatMap(encodeSuccess(value), Console.log)),
        Effect.catch((error) =>
          isDeclaredError(error)
            ? Effect.flatMap(encodeError(error), Console.error).pipe(
                Effect.andThen(Effect.fail(new ProcedureFailed({ tag: procedure.tag })))
              )
            : Effect.die(error)
        )
      )
    })
  )
  return procedure.description === undefined ? command : Command.withDescription(command, procedure.description)
}

/**
 * Builds a command with one subcommand per procedure in `group`, calling them
 * through `client`.
 *
 * @since 0.0.0
 * @category constructors
 */
export const make = <Rpcs extends Rpc.Any, E>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: {
    readonly name: string
    readonly description?: string | undefined
    readonly client: RpcClient.RpcClient.Flat<Rpcs, E>
  }
) => {
  const call = erase(options.client)
  const root = Command.make(options.name).pipe(
    Command.withSubcommands(Array.map(procedures(group), (procedure) => procedureCommand(call, procedure)))
  )
  return options.description === undefined ? root : Command.withDescription(root, options.description)
}

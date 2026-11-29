/**
 * Derives a CLI from an RPC group: one subcommand per exposed procedure, one
 * flag per payload field.
 *
 * - Only the procedures listed in `expose` get a subcommand, so a new
 *   procedure reaches the command line only when someone adds it there.
 * - Command names are the procedure tags in kebab case (`GetSystemStats` becomes
 *   `get-system-stats`), and their help text is the `OpenRpc.Description`
 *   annotation.
 * - A field whose type is a string, number, boolean or literal takes its value
 *   as a plain string (`--max-items 10`). Any other field takes JSON
 *   (`--workflow '{"3": {...}}'`). `--json` takes the whole payload as one
 *   object, and flags given as well override its fields. The result is decoded
 *   with the procedure's own payload schema before anything is sent, so the
 *   CLI rejects what the server would reject.
 * - A procedure that can change or delete data (`Tool.Destructive`, which
 *   defaults to true, on a procedure that is not `Tool.Readonly`, the same
 *   reading MCP clients give those hints) runs only with `--yes`. Without it
 *   the command fails with `ConfirmationRequired` and sends nothing.
 * - `headers` runs before every call, so a CLI talking to a remote host can
 *   send a token (from `Config`) to the host's RPC middleware.
 * - The result is printed as JSON; a streaming procedure prints one JSON line
 *   per element. A declared error, or an error from the server's middleware, is
 *   printed as JSON to stderr and fails the command with `ProcedureFailed`,
 *   which `runMain` does not print again.
 * - Names the CLI cannot use (a procedure missing from the group, a field whose
 *   flag the CLI reserves, two flags or commands with one name) make every
 *   command die with a `DefinitionError`.
 *
 * The CLI calls procedures through any flat client for the group, so the same
 * commands can run the handlers in-process or talk to a remote host.
 *
 * @since 0.0.0
 */
import { Array, Console, Context, Effect, Option, pipe, Runtime, Schema, SchemaAST, Stream, String } from "effect"
import { Tool } from "effect/ai"
import { Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import {
  type Call,
  callStream,
  type Codec,
  DefinitionError,
  erase,
  exposed,
  type Procedure,
  procedures
} from "./internal/erasedRpc.ts"

export {
  /**
   * @since 0.0.0
   * @category errors
   */
  DefinitionError
} from "./internal/erasedRpc.ts"

/**
 * A procedure answered with one of its declared errors, or its middleware
 * refused the call. The error itself has already been printed to stderr, so
 * `runMain` exits with code 1 and prints nothing more.
 *
 * @since 0.0.0
 * @category errors
 */
export class ProcedureFailed extends Schema.TaggedError<ProcedureFailed, { readonly brand: unique symbol }>()(
  "ProcedureFailed",
  { tag: Schema.String }
) {
  override readonly [Runtime.errorReported] = false
}

/**
 * A flag's value could not be read: a plain value its schema rejects, or text
 * that is not JSON where JSON is expected.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidFlag extends Schema.TaggedError<InvalidFlag, { readonly brand: unique symbol }>()("InvalidFlag", {
  flag: Schema.String,
  message: Schema.String
}) {}

/**
 * The payload built from `--json` and the flags does not match the
 * procedure's payload schema, for example because a required field is missing.
 * Nothing was sent.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidInput extends Schema.TaggedError<InvalidInput, { readonly brand: unique symbol }>()(
  "InvalidInput",
  {
    command: Schema.String,
    message: Schema.String
  }
) {}

/**
 * A command that can change or delete data on the server was run without
 * `--yes`. Nothing was sent.
 *
 * @since 0.0.0
 * @category errors
 */
export class ConfirmationRequired extends Schema.TaggedError<ConfirmationRequired, { readonly brand: unique symbol }>()(
  "ConfirmationRequired",
  { command: Schema.String }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `${this.command} can change or delete data on the server. Run it again with --yes to go ahead.`
  }
}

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
  (SchemaAST.isUnion(ast) &&
    Array.some(ast.types, isPlainLeaf) &&
    Array.every(ast.types, (member) => SchemaAST.isUndefined(member) || isPlainLeaf(member)))

/** Flags every command has, or that the Effect CLI reads before any command. */
const RESERVED_FLAGS = new Set(["json", "yes", "help", "version", "wizard", "completions", "log-level"])

// The config key of the `--json` flag; no payload field can be named this.
const JSON_KEY = "~json"

// Read as MCP reads the hints: `destructiveHint` only means something on a tool that is not read-only.
const needsConfirmation = (procedure: Procedure): boolean =>
  !Context.get(procedure.annotations, Tool.Readonly) && Context.get(procedure.annotations, Tool.Destructive)

const parseJson: (input: string) => Effect.Effect<unknown, Schema.SchemaError> = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
)
const parseJsonObject = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

// Reads one flag into the JSON form of its field, so that it can be merged
// with `--json` and the whole payload decoded once.
const flagReader = (field: Codec): ((input: string) => Effect.Effect<unknown, Schema.SchemaError>) => {
  if (!isPlainLeaf(field.ast)) {
    return parseJson
  }
  const decode = Schema.decodeUnknownEffect(Schema.toCodecStringTree(field))
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(field))
  return (input) => Effect.flatMap(decode(input), encode)
}

const jsonEncoder = (
  schema: Codec,
  space: number | undefined
): ((value: unknown) => Effect.Effect<string, Schema.SchemaError>) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema), { space }))

/** Checks the flag names of one procedure, adding what is wrong to `problems`. */
const checkFlags = (procedure: Procedure, problems: Array<string>): void => {
  const taken = new Map<string, string>()
  for (const field of procedure.fields ?? []) {
    const flag = kebabCase(field.name)
    const other = taken.get(flag)
    if (RESERVED_FLAGS.has(flag)) {
      problems.push(`${procedure.tag}: field "${field.name}" would be --${flag}, which the CLI reserves`)
    } else if (other !== undefined) {
      problems.push(`${procedure.tag}: fields "${other}" and "${field.name}" would both be --${flag}`)
    }
    taken.set(flag, field.name)
  }
}

const procedureCommand = <EH, RH>(
  call: Call,
  procedure: Procedure,
  headers: Effect.Effect<Headers.Input, EH, RH> | undefined,
  definitions: Effect.Effect<void>
) => {
  const fields = procedure.fields ?? []
  const flags: Record<string, Flag.Flag<Option.Option<string>>> = {}
  for (const field of fields) {
    flags[field.name] = Flag.String(kebabCase(field.name)).pipe(
      Flag.withDescription(isPlainLeaf(field.schema.ast) ? field.name : `${field.name} (JSON)`),
      Flag.optional
    )
  }
  if (procedure.fields !== undefined) {
    flags[JSON_KEY] = Flag.String("json").pipe(
      Flag.withDescription("The whole payload as one JSON object. Flags given as well override its fields."),
      Flag.optional
    )
  }
  const confirmation: Record<string, Flag.Flag<boolean>> = needsConfirmation(procedure)
    ? {
        yes: Flag.Boolean("yes").pipe(
          Flag.withDescription("Go ahead with the change; without it nothing is sent."),
          Flag.withDefault(false)
        )
      }
    : {}
  const name = kebabCase(procedure.tag)
  const readers = new Map(Array.map(fields, (field) => [field.name, flagReader(field.schema)] as const))
  const decodePayload = Schema.decodeUnknownEffect(Schema.toCodecJson(procedure.payload))
  const encodeSuccess = jsonEncoder(procedure.success, procedure.stream ? undefined : 2)
  const encodeError = jsonEncoder(procedure.error, 2)
  const isDeclaredError = Schema.is(procedure.error)

  const command = Command.make(
    name,
    { payload: flags, confirmation },
    Effect.fnUntraced(function* ({ confirmation: confirmed, payload: input }) {
      yield* definitions
      let payload: unknown = undefined
      if (procedure.fields !== undefined) {
        const encoded: Record<string, unknown> = {}
        const json = input[JSON_KEY] ?? Option.none()
        if (Option.isSome(json)) {
          Object.assign(
            encoded,
            yield* parseJsonObject(json.value).pipe(
              Effect.mapError((error) => new InvalidFlag({ flag: "json", message: error.message }))
            )
          )
        }
        for (const field of fields) {
          const raw = input[field.name] ?? Option.none()
          const read = readers.get(field.name)
          if (Option.isSome(raw) && read !== undefined) {
            encoded[field.name] = yield* read(raw.value).pipe(
              Effect.mapError((error) => new InvalidFlag({ flag: kebabCase(field.name), message: error.message }))
            )
          }
        }
        payload = yield* decodePayload(encoded).pipe(
          Effect.mapError((error) => new InvalidInput({ command: name, message: error.message }))
        )
      }
      if (confirmed["yes"] === false) {
        return yield* new ConfirmationRequired({ command: name })
      }
      const options = headers === undefined ? undefined : { headers: yield* headers }
      return yield* callStream(call, procedure.tag, payload, options).pipe(
        Stream.runForEach((value) => Effect.flatMap(encodeSuccess(value), (json) => Console.log(json))),
        Effect.catch((error) =>
          isDeclaredError(error)
            ? Effect.flatMap(encodeError(error), (json) => Console.error(json)).pipe(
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
 * @since 0.0.0
 * @category models
 */
export interface Options<Rpcs extends Rpc.Any, E, EH, RH> {
  readonly client: RpcClient.RpcClient.Flat<Rpcs, E>
  /** The procedures that get a subcommand. */
  readonly expose: ReadonlyArray<Rpcs["_tag"]>
  /** Headers sent with every call, such as `authorization` for a remote host. */
  readonly headers?: Effect.Effect<Headers.Input, EH, RH> | undefined
}

/**
 * One command per procedure in `expose`, calling them through `client`. Use
 * this to put the derived commands beside hand-written ones under one root.
 *
 * @since 0.0.0
 * @category constructors
 */
export const subcommands = <Rpcs extends Rpc.Any, E, EH = never, RH = never>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: Options<Rpcs, E, EH, RH>
) => {
  const call = erase(options.client)
  const problems: Array<string> = []
  const selected = exposed(procedures(group), options.expose, problems)
  const commands = new Map<string, string>()
  for (const procedure of selected) {
    checkFlags(procedure, problems)
    const name = kebabCase(procedure.tag)
    const other = commands.get(name)
    if (other !== undefined) {
      problems.push(`"${other}" and "${procedure.tag}" would both be the command ${name}`)
    }
    commands.set(name, procedure.tag)
  }
  // The error type adds the procedure's declared error, checked at runtime.
  const definitions: Effect.Effect<void> = Array.isArrayNonEmpty(problems)
    ? Effect.die(new DefinitionError({ problems }))
    : Effect.void
  return Array.map(selected, (procedure) => procedureCommand(call, procedure, options.headers, definitions))
}

/**
 * Builds a command with one subcommand per procedure in `expose`, calling them
 * through `client`.
 *
 * @since 0.0.0
 * @category constructors
 */
export const make = <Rpcs extends Rpc.Any, E, EH = never, RH = never>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: Options<Rpcs, E, EH, RH> & {
    readonly name: string
    readonly description?: string | undefined
  }
) => {
  const root = Command.make(options.name).pipe(Command.withSubcommands(subcommands(group, options)))
  return options.description === undefined ? root : Command.withDescription(root, options.description)
}

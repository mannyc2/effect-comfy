/**
 * Derives a CLI from an RPC group: one subcommand per exposed procedure, one
 * flag per payload field.
 *
 * - Only the procedures listed in `expose` get a subcommand, so a new
 *   procedure reaches the command line only when someone adds it there.
 * - Command names are the procedure tags in kebab case (`GetSystemStats` becomes
 *   `get-system-stats`), and their help text is the `OpenRpc.Description`
 *   annotation.
 * - The flags are the fields of the payload as a caller writes it, so a
 *   `Schema.Class` payload has them as a `Schema.Struct` does. A field that
 *   JSON writes as a string, number, boolean or literal, or as one of them or
 *   null, takes its value as plain text (`--max-items 10`); that includes a
 *   date, a URL and a bigint. A boolean field is a flag of its own: `--front`,
 *   `--no-front` or `--front false`. Any other field takes JSON
 *   (`--workflow '{"3": {...}}'`). `--json` takes the whole payload as one
 *   object, and flags given as well override its fields; a payload that is
 *   not an object (a string, an array) is given as `--json` alone. The result
 *   is decoded with the procedure's own payload schema before anything is
 *   sent, so the CLI rejects what the server would reject, and a value it
 *   rejects is shown as a message.
 * - A procedure that can change or delete data (`Tool.Destructive`, which
 *   defaults to true, on a procedure that is not `Tool.Readonly`, the same
 *   reading MCP clients give those hints) runs only with `--yes`. Without it
 *   the command fails with `ConfirmationRequired` and sends nothing.
 * - `headers` runs before every call, so a CLI talking to a remote host can
 *   send a token (from `Config`) to the host's RPC middleware.
 * - The result is printed as JSON; a streaming procedure prints one JSON line
 *   per element. A declared error, an error from the server's middleware, or
 *   the client's `RpcClientError` (the server could not be reached, or its
 *   answer read) is printed as JSON to stderr and fails the command with
 *   `ProcedureFailed`, which `runMain` does not print again.
 * - Names the CLI cannot use (a procedure missing from the group, a tag or
 *   field with no letter or digit, whose name would be empty, a field whose
 *   flag the CLI reserves, two flags or commands with one name) make every
 *   command die with a `DefinitionError`, which lists them all. The CLI
 *   reserves `--json` and `--yes`, the Effect CLI's built-in flags with their
 *   one-letter aliases (`-h`, `-v`), and the `--no-` form of each boolean
 *   among them.
 *
 * The CLI calls procedures through any flat client for the group, so the same
 * commands can run the handlers in-process or talk to a remote host. A
 * command builds the client when it runs, once its input is checked, so
 * `--help`, or a command refused for its input, connects nowhere.
 *
 * @since 0.0.0
 */
import {
  Array,
  Console,
  Context,
  Effect,
  Option,
  Record,
  Result,
  Runtime,
  Schema,
  SchemaAST,
  Stream,
  String
} from "effect"
import { Tool } from "effect/ai"
import { CliError, Command, CommandSpec, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { type Rpc, type RpcClient, RpcClientError, type RpcGroup } from "effect/rpc"
import {
  type Call,
  callStream,
  clashes,
  type Codec,
  DefinitionError,
  erase,
  exposed,
  type Field,
  Input,
  type Procedure,
  procedures
} from "../internal/erasedRpc.ts"

export {
  /**
   * @since 0.0.0
   * @category errors
   */
  DefinitionError
} from "../internal/erasedRpc.ts"

/**
 * A procedure answered with one of its declared errors, its middleware refused
 * the call, or the client could not reach it (`RpcClientError`). The error
 * itself has already been printed to stderr, so `runMain` exits with code 1
 * and prints nothing more.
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
}) {
  /**
   * What the Effect CLI shows the user in place of the error.
   *
   * @since 0.0.2
   */
  override get [CliError.userMessage](): string {
    return `--${this.flag}: ${this.message}`
  }
}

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
) {
  /**
   * What the Effect CLI shows the user in place of the error.
   *
   * @since 0.0.2
   */
  override get [CliError.userMessage](): string {
    return `${this.command}: ${this.message}`
  }
}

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

  /**
   * What the Effect CLI shows the user in place of the error.
   *
   * @since 0.0.2
   */
  override get [CliError.userMessage](): string {
    return this.message
  }
}

// Command and flag names: `GetSystemStats` is `get-system-stats`, `promptId` is `--prompt-id`.
const kebabCase = String.kebabCase

const isPlainValue = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isString(ast) ||
  SchemaAST.isNumber(ast) ||
  SchemaAST.isBoolean(ast) ||
  SchemaAST.isLiteral(ast) ||
  SchemaAST.isEnum(ast) ||
  SchemaAST.isTemplateLiteral(ast) ||
  (SchemaAST.isUnion(ast) &&
    Array.some(ast.types, (member) => isPlainValue(member)) &&
    Array.every(
      ast.types,
      (member) => SchemaAST.isUndefined(member) || SchemaAST.isNull(member) || isPlainValue(member)
    ))

// Read by the field's JSON form, in which a date, a URL or a bigint is a
// string too, rather than by its type.
const takesText = (field: Codec): boolean => isPlainValue(SchemaAST.toEncoded(Schema.toCodecJson(field).ast))

// A boolean, or a boolean that may be left out; not one that may be null,
// which a flag of its own could not set.
const isBooleanField = (field: Codec): boolean =>
  SchemaAST.isBoolean(field.ast) ||
  (SchemaAST.isUnion(field.ast) &&
    Array.some(field.ast.types, (member) => SchemaAST.isBoolean(member)) &&
    Array.every(field.ast.types, (member) => SchemaAST.isBoolean(member) || SchemaAST.isUndefined(member)))

/**
 * Flags every command has, or that the Effect CLI reads before any command,
 * by every name they answer to: a one-letter alias and the `--no-` form of a
 * boolean too.
 */
const RESERVED_FLAGS: ReadonlySet<string> = new Set([
  "json",
  "yes",
  "no-yes",
  ...Option.match(CommandSpec.resolve(Command.make("builtins"), ["builtins"]), {
    onNone: () => [],
    onSome: (spec) =>
      Array.flatMap(spec.flags, (flag) => [
        flag.name,
        ...flag.aliases,
        ...Option.toArray(Option.fromUndefinedOr(flag.negation))
      ])
  })
])

// The config key of the `--json` flag; no payload field can be named this.
const JSON_KEY = "~json"

// Read as MCP reads the hints: `destructiveHint` only means something on a tool that is not read-only.
const needsConfirmation = (procedure: Procedure): boolean =>
  !Context.get(procedure.annotations, Tool.Readonly) && Context.get(procedure.annotations, Tool.Destructive)

const parseJson: (input: string) => Effect.Effect<unknown, Schema.SchemaError> = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
)
const parseJsonObject = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

type FlagInput = Readonly<Record<string, Option.Option<string>>>

// Reads `--json` with `parse`, or gives `empty` when it was not given.
const readJson =
  <A>(parse: (json: string) => Effect.Effect<A, Schema.SchemaError>, empty: A) =>
  (input: FlagInput): Effect.Effect<A, InvalidFlag> =>
    Option.match(Option.flatten(Record.get(input, JSON_KEY)), {
      onNone: () => Effect.succeed(empty),
      onSome: (json) =>
        parse(json).pipe(Effect.mapError((error) => new InvalidFlag({ flag: "json", message: error.message })))
    })

const readJsonObject = readJson((json) => parseJsonObject(json), {})
const readJsonValue = readJson((json) => parseJson(json), undefined)

// Reads one flag into the JSON form of its field, so that it can be merged
// with `--json` and the whole payload decoded once.
const flagReader = (field: Codec): ((input: string) => Effect.Effect<unknown, Schema.SchemaError>) => {
  if (!takesText(field)) {
    return parseJson
  }
  const decode = Schema.decodeUnknownEffect(Schema.toCodecStringTree(field))
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(field))
  return (input) => Effect.flatMap(decode(input), (value) => encode(value))
}

const jsonEncoder = (
  schema: Codec,
  space: number | undefined
): ((value: unknown) => Effect.Effect<string, Schema.SchemaError>) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema), { space }))

// What every Effect RPC client fails with when the server cannot be reached
// or its answer read, whatever the procedure declares.
const isClientError = Schema.is(RpcClientError.RpcClientError)
const encodeClientError = jsonEncoder(RpcClientError.RpcClientError, 2)

// The fields of an object payload, each of which can be a flag.
const fieldsOf = (procedure: Procedure): ReadonlyArray<Field> =>
  Input.$is("Object")(procedure.input) ? procedure.input.fields : []

// The names a field's flag answers to: its own, and for a boolean the `--no-`
// form that sets it to false.
const flagNames = (field: Field): ReadonlyArray<string> => {
  const flag = kebabCase(field.name)
  return isBooleanField(field.schema) ? [flag, `no-${flag}`] : [flag]
}

const reservedName = (field: Field): Option.Option<string> =>
  Array.findFirst(flagNames(field), (flag) => RESERVED_FLAGS.has(flag))

/**
 * What is wrong with the flag names of one procedure. An empty name is
 * reported once, and not again as a clash.
 */
const flagProblems = (procedure: Procedure): ReadonlyArray<string> => {
  const [named, empty] = Array.partition(fieldsOf(procedure), (field) =>
    String.isEmpty(kebabCase(field.name)) ? Result.fail(field.name) : Result.succeed(field)
  )
  const names = Array.flatMap(named, (field) => Array.map(flagNames(field), (flag) => ({ field: field.name, flag })))
  return [
    ...Array.map(empty, (field) => `${procedure.tag}: field "${field}" would be a flag with an empty name`),
    ...Array.filterMap(named, (field) =>
      Option.match(reservedName(field), {
        onNone: () => Result.failVoid,
        onSome: (flag) =>
          Result.succeed(`${procedure.tag}: field "${field.name}" would be --${flag}, which the CLI reserves`)
      })
    ),
    ...clashes(
      names,
      ({ flag }) => flag,
      (earlier, later, flag) =>
        `${procedure.tag}: fields "${earlier.field}" and "${later.field}" would both be --${flag}`
    )
  ]
}

const commandName = (procedure: Procedure): string => kebabCase(procedure.tag)

// The first item with each name, leaving out empty names. The Effect CLI
// refuses a command or flag name given twice before any command runs, which
// would hide the DefinitionError naming the procedures and fields, so only
// these are handed to it; each item left out is a reported problem.
const firstOfEachName = <A>(items: ReadonlyArray<A>, nameOf: (item: A) => string): ReadonlyArray<A> =>
  Array.dedupeWith(
    Array.filter(items, (item) => String.isNonEmpty(nameOf(item))),
    (self, that) => nameOf(self) === nameOf(that)
  )

// The fields that get a flag. Reserved names are left out too: a field named
// `json` or `yes` would give its command that flag twice.
const flaggedFields = (procedure: Procedure): ReadonlyArray<Field> =>
  firstOfEachName(
    Array.filter(fieldsOf(procedure), (field) => Option.isNone(reservedName(field))),
    (field) => kebabCase(field.name)
  )

// A field's flag, read as text. A boolean's is a flag of its own, given bare
// to set it, with `--no-` to clear it, or with a value as any other flag.
const fieldFlag = (field: Field): Flag.Flag<Option.Option<string>> => {
  const name = kebabCase(field.name)
  if (isBooleanField(field.schema)) {
    return Flag.Boolean(name).pipe(
      Flag.withDescription(field.name),
      Flag.optional,
      Flag.map((value) => Option.map(value, (set) => (set ? "true" : "false")))
    )
  }
  return Flag.String(name).pipe(
    Flag.withDescription(takesText(field.schema) ? field.name : `${field.name} (JSON)`),
    Flag.optional
  )
}

// `--json`: the whole payload, which flags given as well override the fields
// of when it is an object. A payload that is not an object has no other flag.
const jsonFlag = (procedure: Procedure): Option.Option<Flag.Flag<Option.Option<string>>> =>
  Input.$match(procedure.input, {
    None: () => Option.none(),
    Object: () =>
      Option.some(
        Flag.String("json").pipe(
          Flag.withDescription("The whole payload as one JSON object. Flags given as well override its fields."),
          Flag.optional
        )
      ),
    Value: () =>
      Option.some(
        Flag.String("json").pipe(
          Flag.withDescription("The payload, as JSON"),
          Flag.map((json) => Option.some(json))
        )
      )
  })

const procedureCommand = <EC, RC, EH, RH>(
  client: Effect.Effect<Call, EC, RC>,
  procedure: Procedure,
  headers: Effect.Effect<Headers.Input, EH, RH> | undefined,
  definitions: Effect.Effect<void>
) => {
  const fields = flaggedFields(procedure)
  // One reader per field, under the field's name; `--json` takes the whole payload.
  const readers = Array.map(fields, (field) => ({
    field: field.name,
    flag: kebabCase(field.name),
    read: flagReader(field.schema)
  }))
  const flags: Record<string, Flag.Flag<Option.Option<string>>> = Record.fromEntries([
    ...Array.map(fields, (field) => [field.name, fieldFlag(field)] as const),
    ...Option.toArray(Option.map(jsonFlag(procedure), (flag) => [JSON_KEY, flag] as const))
  ])
  const confirmation: Record<string, Flag.Flag<boolean>> = needsConfirmation(procedure)
    ? {
        yes: Flag.Boolean("yes").pipe(
          Flag.withDescription("Go ahead with the change; without it nothing is sent."),
          Flag.withDefault(false)
        )
      }
    : {}
  const name = commandName(procedure)
  const decodePayload = Schema.decodeUnknownEffect(Schema.toCodecJson(procedure.payload))
  const encodeSuccess = jsonEncoder(procedure.success, procedure.stream ? undefined : 2)
  const encodeError = jsonEncoder(procedure.error, 2)
  const isDeclaredError = Schema.is(procedure.error)
  const printFailure = Effect.fnUntraced(function* (json: Effect.Effect<string, Schema.SchemaError>) {
    yield* Console.error(yield* json)
    return yield* new ProcedureFailed({ tag: procedure.tag })
  })

  // The `--json` object, with each flag given replacing its field.
  const readObject = Effect.fnUntraced(function* (input: FlagInput) {
    const fromJson = yield* readJsonObject(input)
    const fromFlags = yield* Effect.forEach(readers, ({ field, flag, read }) =>
      Option.match(Option.flatten(Record.get(input, field)), {
        onNone: () => Effect.succeedNone,
        onSome: (raw) =>
          read(raw).pipe(
            Effect.map((value) => Option.some([field, value] as const)),
            Effect.mapError((error) => new InvalidFlag({ flag, message: error.message }))
          )
      })
    )
    return { ...fromJson, ...Record.fromEntries(Array.getSomes(fromFlags)) }
  })

  // The payload in its JSON form, decoded with the procedure's payload schema.
  const readPayload = Effect.fnUntraced(function* (input: FlagInput) {
    const json: unknown = Input.$is("Value")(procedure.input) ? yield* readJsonValue(input) : yield* readObject(input)
    return yield* decodePayload(json).pipe(
      Effect.mapError((error) => new InvalidInput({ command: name, message: error.message }))
    )
  })

  const command = Command.make(
    name,
    { payload: flags, confirmation },
    Effect.fnUntraced(function* ({ confirmation: confirmed, payload: input }) {
      yield* definitions
      const payload = Input.$is("None")(procedure.input) ? undefined : yield* readPayload(input)
      if (confirmed["yes"] === false) {
        return yield* new ConfirmationRequired({ command: name })
      }
      // Built only now, once the input is known to be sent.
      const call = yield* client
      const options = headers === undefined ? undefined : { headers: yield* headers }
      return yield* callStream(call, procedure.tag, payload, options).pipe(
        Stream.runForEach((value) => Effect.flatMap(encodeSuccess(value), (json) => Console.log(json))),
        Effect.catch((error) =>
          isDeclaredError(error)
            ? printFailure(encodeError(error))
            : isClientError(error)
              ? printFailure(encodeClientError(error))
              : Effect.die(error)
        )
      )
    }, Effect.scoped)
  )
  return procedure.description === undefined ? command : Command.withDescription(command, procedure.description)
}

/**
 * @since 0.0.0
 * @category models
 */
export interface Options<Rpcs extends Rpc.Any, E, EC, RC, EH, RH> {
  /**
   * The client the commands call through. A command builds it when it runs,
   * once its input is checked, in a scope that closes when the command ends,
   * so a command that is never run, or `--help`, builds no client.
   */
  readonly client: Effect.Effect<RpcClient.RpcClient.Flat<Rpcs, E>, EC, RC>
  /** The procedures that get a subcommand. */
  readonly expose: ReadonlyArray<Rpcs["_tag"]>
  /** Headers sent with every call, such as `authorization` for a remote host. */
  readonly headers?: Effect.Effect<Headers.Input, EH, RH> | undefined
}

// The problems with the names `options` give the CLI, and the procedures
// that get a command.
const definitionsOf = <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>, expose: ReadonlyArray<string>) => {
  const { selected, problems: unknown } = exposed(procedures(group), expose)
  // An empty name is reported once, and not again as a clash.
  const [named, unnamed] = Array.partition(selected, (procedure) =>
    String.isEmpty(commandName(procedure)) ? Result.fail(procedure.tag) : Result.succeed(procedure)
  )
  const problems = [
    ...unknown,
    ...Array.map(unnamed, (tag) => `"${tag}" would be a command with an empty name`),
    ...Array.flatMap(selected, (procedure) => flagProblems(procedure)),
    ...clashes(
      named,
      (procedure) => commandName(procedure),
      (earlier, later, name) => `"${earlier.tag}" and "${later.tag}" would both be the command ${name}`
    )
  ]
  return {
    // Run by every command first, so each of them dies with the problems.
    definitions: Array.isArrayNonEmpty(problems) ? Effect.die(new DefinitionError({ problems })) : Effect.void,
    commanded: firstOfEachName(selected, (procedure) => commandName(procedure))
  }
}

const derive = <Rpcs extends Rpc.Any, E, EC, RC, EH, RH>(
  options: Options<Rpcs, E, EC, RC, EH, RH>,
  definitions: Effect.Effect<void>,
  commanded: ReadonlyArray<Procedure>
) => {
  const client = Effect.map(options.client, (flat) => erase(flat))
  return Array.map(commanded, (procedure) => procedureCommand(client, procedure, options.headers, definitions))
}

/**
 * One command per procedure in `expose`, calling them through `client`. Use
 * this to put the derived commands beside hand-written ones under one root.
 * A command dies with the `DefinitionError` when it runs, so when no
 * procedure in `expose` can be a command, there is no command to report it.
 *
 * **Example** (Putting derived commands beside a hand-written one)
 *
 * ```ts import.meta.vitest
 * import { Array, Schema } from "effect"
 * import { Command } from "effect/cli"
 * import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
 * import { RpcCli } from "effect-comfy/cli"
 *
 * class Greeter extends RpcGroup.make(
 *   Rpc.make("Greet", { payload: { name: Schema.String }, success: Schema.String })
 * ) {}
 *
 * const client = RpcTest.makeClient(Greeter, { flatten: true })
 * const derived = RpcCli.subcommands(Greeter, { client, expose: ["Greet"] })
 * const cli = Command.make("studio").pipe(Command.withSubcommands([Command.make("paint"), ...derived]))
 *
 * Array.flatMap(cli.subcommands, (group) => Array.map(group.commands, (command) => command.name)) // => ["paint", "greet"]
 * ```
 *
 * @since 0.0.0
 * @category constructors
 */
export const subcommands = <Rpcs extends Rpc.Any, E, EC = never, RC = never, EH = never, RH = never>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: Options<Rpcs, E, EC, RC, EH, RH>
) => {
  const { commanded, definitions } = definitionsOf(group, options.expose)
  return derive(options, definitions, commanded)
}

/**
 * Builds a command with one subcommand per procedure in `expose`, calling them
 * through `client`. Run without a subcommand, it shows its help, or dies with
 * the `DefinitionError` as its subcommands do.
 *
 * **Example** (A command-line program for an RPC group)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect, Layer, Schema } from "effect"
 * import { Tool } from "effect/ai"
 * import { Command } from "effect/cli"
 * import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
 * import { TestConsole } from "effect/testing"
 * import { RpcCli } from "effect-comfy/cli"
 *
 * const Greet = Rpc.make("Greet", { payload: { name: Schema.String }, success: Schema.String })
 * class Greeter extends RpcGroup.make(Greet.annotate(Tool.Readonly, true)) {}
 *
 * const cli = RpcCli.make(Greeter, {
 *   name: "greeter",
 *   client: RpcTest.makeClient(Greeter, { flatten: true }),
 *   expose: ["Greet"]
 * })
 *
 * const program = Effect.gen(function* () {
 *   yield* Command.runWith(cli, { version: "1.0.0" })(["greet", "--name", "Ada"])
 *   return yield* TestConsole.logLines
 * })
 *
 * const handlers = Greeter.toLayer({ Greet: ({ name }) => Effect.succeed(`Hello, ${name}`) })
 * const Env = Layer.mergeAll(handlers, NodeServices.layer, TestConsole.layer)
 *
 * await Effect.runPromise(program.pipe(Effect.provide(Env))) // => ['"Hello, Ada"']
 * ```
 *
 * @since 0.0.0
 * @category constructors
 */
export const make = <Rpcs extends Rpc.Any, E, EC = never, RC = never, EH = never, RH = never>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: Options<Rpcs, E, EC, RC, EH, RH> & {
    readonly name: string
    readonly description?: string | undefined
  }
) => {
  const { commanded, definitions } = definitionsOf(group, options.expose)
  const root = Command.make(options.name, {}, () =>
    Effect.andThen(definitions, Effect.fail(new CliError.ShowHelp({ commandPath: [options.name], errors: [] })))
  ).pipe(Command.withSubcommands(derive(options, definitions, commanded)))
  return options.description === undefined ? root : Command.withDescription(root, options.description)
}

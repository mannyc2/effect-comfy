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
 *   `Schema.Class` payload has them as a `Schema.Struct` does, and a union of
 *   objects has the fields of them all. A field that
 *   JSON writes as a string, number, boolean or literal, or as one of them or
 *   null, takes its value as plain text (`--max-items 10`); that includes a
 *   date, a URL and a bigint. A boolean field, or one that is only `true`, is a
 *   flag of its own: `--front`,
 *   `--no-front` or `--front false`. Any other field takes JSON, typed
 *   (`--workflow '{"3": {...}}'`), from a file (`--workflow @flow.json`) or from
 *   stdin (`--workflow @-`), and a list of plain values one of them as well
 *   (`--status completed`). A flag's help text is the field's
 *   `description` annotation, or its name without one. `--json` takes the
 *   whole payload as one object, and flags given as well override its fields;
 *   a payload that is not an object (a string, an array) is given as `--json`
 *   alone. Each flag parses through `Flag.withSchema` (failing with
 *   `CliError.InvalidValue` on bad syntax), and the merged payload is decoded
 *   with the procedure's own payload schema before anything is sent, so the
 *   CLI rejects what the server would reject, and a field of `--json` that the
 *   payload does not have. A workflow is the exception: the call checks it, and
 *   says what is wrong with it.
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
  Predicate,
  Record,
  Result,
  Runtime,
  Schema,
  SchemaAST,
  SchemaGetter,
  SchemaIssue,
  Stdio,
  Stream,
  String
} from "effect"
import { Tool } from "effect/ai"
import { CliError, Command, CommandSpec, Flag, Primitive } from "effect/cli"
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
  {
    tag: Schema.String,
    /**
     * The error that was printed, for a program that has more to say about it.
     *
     * @since 0.0.11
     */
    cause: Schema.optional(Schema.Defect())
  }
) {
  override readonly [Runtime.errorReported] = false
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

const isBooleanAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isBoolean(ast) || (SchemaAST.isLiteral(ast) && Predicate.isBoolean(ast.literal))

// A boolean (or only `true`), or one that may be left out; not one that may be
// null, which a flag of its own could not set.
const isBooleanField = (field: Codec): boolean =>
  isBooleanAst(field.ast) ||
  (SchemaAST.isUnion(field.ast) &&
    Array.some(field.ast.types, (member) => isBooleanAst(member)) &&
    Array.every(field.ast.types, (member) => isBooleanAst(member) || SchemaAST.isUndefined(member)))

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

// Read as MCP reads the hints: `destructiveHint` only means something on a tool that is not read-only.
const needsConfirmation = (procedure: Procedure): boolean =>
  !Context.get(procedure.annotations, Tool.Readonly) && Context.get(procedure.annotations, Tool.Destructive)

const onlyDecoded = "CLI flag values are only decoded"

// JSON as it was typed, or from what `@file` or `@-` names: no JSON begins with
// an `@`. An argument holds 128 KB at most, and every user of the computer can
// read it.
const JsonText = Schema.String.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transformEffect((typed) => {
      if (!String.startsWith(typed, "@")) {
        return Effect.succeed(typed)
      }
      const read =
        typed === "@-"
          ? Stdio.Stdio.pipe(
              Effect.flatMap(({ stdin }) => Stream.mkString(Stream.decodeText(stdin))),
              Effect.mapError(({ message }) => message)
            )
          : Primitive.FileText.parse(String.slice(typed, 1))
      return Effect.mapError(read, (message) => new SchemaIssue.InvalidValue({ message }))
    }),
    encode: SchemaGetter.forbidden(() => onlyDecoded)
  })
)

const JsonUnknown = JsonText.pipe(Schema.decodeTo(Schema.fromJsonString(Schema.Unknown)))

/**
 * A JSON object as the derived commands take one from a flag: typed, or from
 * the file that `@file` names, or from stdin as `@-`. For `Flag.withSchema` in a
 * command written by hand beside the derived ones.
 *
 * @since 0.0.16
 * @category schemas
 */
export const JsonObject = JsonText.pipe(
  Schema.decodeTo(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
)

// What a list of plain values holds.
const plainItem = (field: Codec): Option.Option<Codec> => {
  const ast = SchemaAST.toEncoded(Schema.toCodecJson(field).ast)
  return Array.findFirst(SchemaAST.isUnion(ast) ? ast.types : [ast], (type) =>
    SchemaAST.isArrays(type)
      ? Option.map(
          Option.filter(Array.head(type.rest), (item) => isPlainValue(item)),
          (item) => Schema.make<Codec>(item)
        )
      : Option.none()
  )
}

type Read = (typed: string) => Effect.Effect<unknown, Schema.SchemaError, Command.Environment>

const readerOf = (field: Codec): Read => {
  if (takesText(field)) {
    const decode = Schema.decodeUnknownEffect(Schema.toCodecStringTree(field))
    const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(field))
    return (typed) => Effect.flatMap(decode(typed), (value) => encode(value))
  }
  const readJson: Read = Schema.decodeEffect(JsonUnknown)
  return Option.match(plainItem(field), {
    onNone: () => readJson,
    onSome: (item) => {
      const readItem = readerOf(item)
      const readField = Schema.decodeEffect(
        JsonText.pipe(Schema.decodeTo(Schema.fromJsonString(Schema.toEncoded(Schema.toCodecJson(field)))))
      )
      // What is JSON of the field keeps that meaning. An empty text is a variable not set, and a comma two values.
      return (typed) =>
        readField(typed).pipe(
          Effect.catch((error) =>
            /^\s*(?:[[@]|$)|,/.test(typed)
              ? Effect.fail(error)
              : Effect.map(readItem(typed), (value) => Array.of(value))
          )
        )
    }
  })
}

// Reads one flag into the JSON form of its field, so that it can be merged
// with `--json` and the whole payload decoded once.
const fieldSchema = (field: Codec): Schema.Codec<unknown, string, Command.Environment> => {
  const read = readerOf(field)
  return Schema.String.pipe(
    Schema.decodeTo(Schema.Unknown, {
      decode: SchemaGetter.transformEffect((typed) => Effect.mapError(read(typed), (error) => error.issue)),
      encode: SchemaGetter.forbidden(() => onlyDecoded)
    })
  )
}

const jsonEncoder = (
  schema: Codec,
  space: number | undefined
): ((value: unknown) => Effect.Effect<string, Schema.SchemaError>) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema), { space }))

// What every Effect RPC client fails with when the server cannot be reached
// or its answer read, whatever the procedure declares.
const isClientError = Schema.is(RpcClientError.RpcClientError)

const hasMessage = Schema.is(Schema.Struct({ message: Schema.NonEmptyString }))
const encodePrinted = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }))

/**
 * Prints `error` to stderr as JSON and fails with `ProcedureFailed`, as a
 * derived command does with an error its procedure declares: for a command
 * written by hand beside the derived ones. The JSON has the error's `message`
 * too, which for many errors is computed and not among the fields `schema`
 * encodes.
 *
 * @since 0.0.11
 * @category constructors
 */
export const printFailure = Effect.fnUntraced(function* <E>(options: {
  readonly tag: string
  readonly schema: Schema.Codec<E, unknown>
  readonly error: E
}): Effect.fn.Return<never, ProcedureFailed | Schema.SchemaError> {
  const { error, schema, tag } = options
  const encoded: unknown = yield* Schema.encodeEffect(Schema.toCodecJson(schema))(error)
  const printed = Predicate.isObject(encoded) && hasMessage(error) ? { message: error.message, ...encoded } : encoded
  yield* Console.error(yield* encodePrinted(printed))
  return yield* new ProcedureFailed({ tag, cause: error })
})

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

// What a field is described as: by its key, by its schema or, when it may be
// left out, by the schema inside.
const descriptionOf = (ast: SchemaAST.AST): string | undefined => {
  const [inner, ...others] = SchemaAST.isUnion(ast)
    ? Array.filter(ast.types, (type) => !SchemaAST.isUndefined(type))
    : []
  return (
    ast.context?.annotations?.description ??
    SchemaAST.resolveDescription(ast) ??
    (inner !== undefined && others.length === 0 ? descriptionOf(inner) : undefined)
  )
}

// How a value is given when it is more than plain text.
const howGiven = (field: Codec): string =>
  takesText(field)
    ? ""
    : Option.isSome(plainItem(field))
      ? " (one, or a JSON list, or @file, or @- for stdin)"
      : " (JSON, or @file, or @- for stdin)"

const flagOf = (field: Field): string => `--${kebabCase(field.name)}`

// A field's flag, decoded to its JSON value via `Flag.withSchema`. A boolean's
// is a flag of its own, given bare to set it, with `--no-` to clear it, or
// with a value as any other flag. Each may be left out, as `--json` can have it.
const fieldFlag = (field: Field): Flag.Flag<Option.Option<unknown>> => {
  const name = kebabCase(field.name)
  const described = `${descriptionOf(field.schema.ast) ?? field.name}${howGiven(field.schema)}`
  const description = field.optional ? described : `${described} (required)`
  if (isBooleanField(field.schema)) {
    return Flag.Boolean(name).pipe(Flag.withDescription(description), Flag.optional)
  }
  return Flag.String(name).pipe(
    Flag.withSchema(fieldSchema(field.schema)),
    Flag.withDescription(description),
    Flag.optional
  )
}

type FlagInput = Readonly<Record<string, Option.Option<unknown>>>

const procedureCommand = <E, EC, RC, EH, RH>(
  client: Effect.Effect<Call<E>, EC, RC>,
  procedure: Procedure,
  headers: Effect.Effect<Headers.Input, EH, RH> | undefined,
  definitions: Effect.Effect<void>
) => {
  const fields = flaggedFields(procedure)
  const fieldFlags: Record<string, Flag.Flag<Option.Option<unknown>>> = Record.fromEntries(
    Array.map(fields, (field) => [field.name, fieldFlag(field)] as const)
  )
  // `--json`: the whole payload, which flags given as well override when it is an object.
  const jsonObject: Record<string, Flag.Flag<Option.Option<Readonly<Record<string, unknown>>>>> = Input.$is("Object")(
    procedure.input
  )
    ? {
        json: Flag.String("json").pipe(
          Flag.withSchema(JsonObject),
          Flag.withDescription(
            "The whole payload as one JSON object, or @file, or @- for stdin. Flags given as well override its fields."
          ),
          Flag.optional
        )
      }
    : {}
  const jsonValue: Record<string, Flag.Flag<unknown>> = Input.$is("Value")(procedure.input)
    ? {
        json: Flag.String("json").pipe(
          Flag.withSchema(JsonUnknown),
          Flag.withDescription("The payload, as JSON, or @file, or @- for stdin")
        )
      }
    : {}
  const confirmation: Record<string, Flag.Flag<boolean>> = needsConfirmation(procedure)
    ? {
        yes: Flag.Boolean("yes").pipe(
          Flag.withDescription("Go ahead with the change; without it nothing is sent."),
          Flag.withDefault(false)
        )
      }
    : {}
  const name = commandName(procedure)
  // A field no one knows is a misspelled one: left out, the call would do something else.
  const decodePayload = Schema.decodeUnknownEffect(Schema.toCodecJson(procedure.payload), { onExcessProperty: "error" })
  const encodeSuccess = jsonEncoder(procedure.success, procedure.stream ? undefined : 2)
  const isDeclaredError = Schema.is(procedure.error)

  // The `--json` object, with each flag given replacing its field.
  const readObject = (
    base: Option.Option<Readonly<Record<string, unknown>>>,
    input: FlagInput
  ): Record<string, unknown> => {
    const fromFlags = Array.filterMap(fields, (field) =>
      Option.match(Option.flatten(Record.get(input, field.name)), {
        onNone: () => Result.failVoid,
        onSome: (value) => Result.succeed([field.name, value] as const)
      })
    )
    return { ...Option.getOrElse(base, () => ({})), ...Record.fromEntries(fromFlags) }
  }

  const command = Command.make(
    name,
    { fields: fieldFlags, jsonObject, jsonValue, confirmation },
    Effect.fnUntraced(function* ({
      confirmation: confirmed,
      fields: fieldInput,
      jsonObject: objectInput,
      jsonValue: valueInput
    }) {
      yield* definitions
      const object = readObject(Option.flatten(Record.get(objectInput, "json")), fieldInput)
      const missing = Array.filter(fields, (field) => !field.optional && !Record.has(object, field.name))
      if (Array.isReadonlyArrayNonEmpty(missing)) {
        const flags = Array.map(missing, (field) => flagOf(field))
        return yield* new InvalidInput({ command: name, message: `Missing ${Array.join(flags, ", ")}` })
      }
      const payload = Input.$is("None")(procedure.input)
        ? undefined
        : yield* decodePayload(
            Input.$is("Value")(procedure.input) ? Option.getOrUndefined(Record.get(valueInput, "json")) : object
          ).pipe(Effect.mapError((error) => new InvalidInput({ command: name, message: error.message })))
      if (confirmed["yes"] === false) {
        return yield* new ConfirmationRequired({ command: name })
      }
      // Built only now, once the input is known to be sent.
      const call = yield* client
      const sent = headers === undefined ? undefined : yield* headers
      return yield* callStream(call, procedure.tag, payload, sent).pipe(
        Stream.runForEach((value) => Effect.flatMap(encodeSuccess(value), (json) => Console.log(json))),
        Effect.catch((error) =>
          isDeclaredError(error)
            ? printFailure({ tag: procedure.tag, schema: procedure.error, error })
            : isClientError(error)
              ? printFailure({ tag: procedure.tag, schema: RpcClientError.RpcClientError, error })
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

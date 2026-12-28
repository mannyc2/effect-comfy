import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Runtime,
  Schema,
  Stdio,
  Stream,
  String
} from "effect"
import { Tool } from "effect/ai"
import { CliError, Command } from "effect/cli"
import { Base64 } from "effect/encoding"
import { FetchHttpClient, HttpClientError } from "effect/http"
import { Rpc, RpcClient, RpcClientError, RpcGroup, RpcSerialization, RpcTest } from "effect/rpc"
import { TestConsole } from "effect/testing"
import { ComfyError, ComfyRpcs } from "../../src/index.ts"
import { RpcCli } from "../../src/cli/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import {
  AssetsEnv,
  authorization,
  client,
  CountHandlers,
  CountRpcs,
  countClient,
  Env,
  Guarded,
  guardedClient,
  generatedId,
  parseJson,
  promptId,
  sentBodies,
  workflow,
  workflowJson
} from "../ComfyRpcEnv.ts"

const runCli = (args: ReadonlyArray<string>, expose: ReadonlyArray<"GetSystemStats" | "QueuePrompt" | "Interrupt">) =>
  Effect.gen(function* () {
    const cli = RpcCli.make(ComfyRpcs.ComfyRpcs, { name: "comfy", client, expose })
    yield* Command.runWith(cli, { version: "0.0.0" })(args)
  }).pipe(Effect.scoped)

const both = ["GetSystemStats", "QueuePrompt"] as const

// The body of each request to interrupt that ComfyUI got.
const interrupts = Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted("/interrupt"))

const parseError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ _tag: Schema.String, message: Schema.String }))
)

const stderr = Effect.map(TestConsole.errorLines, (lines) =>
  Array.join(
    Array.filter(lines, (line) => Predicate.isString(line)),
    "\n"
  )
)

layer(Env, { buildPerTest: true })("RpcCli", (it) => {
  it.effect("derives a subcommand and flags from each procedure", () =>
    Effect.gen(function* () {
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front", "true"], both)
      const [line] = yield* TestConsole.logLines
      assert.deepStrictEqual(yield* parseJson(line), { promptId: generatedId, queueNumber: 0 })
      assert.deepStrictEqual(yield* sentBodies, [
        { prompt: workflow, front: true, prompt_id: generatedId, client_id: generatedId }
      ])
    })
  )

  it.effect("takes the payload as --json, with flags overriding its fields", () =>
    Effect.gen(function* () {
      const json = `{"workflow":${workflowJson},"front":false,"promptId":"${promptId}"}`
      yield* runCli(["queue-prompt", "--json", json, "--front", "true"], both)
      assert.deepStrictEqual(yield* sentBodies, [
        { prompt: workflow, front: true, prompt_id: promptId, client_id: generatedId }
      ])
    })
  )

  it.effect("refuses a field of --json the procedure does not have, and sends nothing", () =>
    Effect.gen(function* () {
      const json = `{"workflow":${workflowJson},"promptID":"${promptId}"}`
      const error = yield* Effect.flip(runCli(["queue-prompt", "--json", json], both))
      assert.instanceOf(error, RpcCli.InvalidInput)
      assert.include(error.message, "promptID")
      assert.deepStrictEqual(yield* sentBodies, [])
    })
  )

  it.effect("prints a declared error to stderr and fails without printing it again", () =>
    Effect.gen(function* () {
      const error = yield* runCli(["queue-prompt", "--workflow", '{"9":{"class_type":"BadNode"}}'], both).pipe(
        Effect.flip
      )
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(error[Runtime.errorReported], false)
      const { cause } = error
      assert.instanceOf(cause, ComfyError.PromptValidationError)
      assert.deepStrictEqual(yield* parseError(yield* stderr), {
        _tag: "PromptValidationError",
        message: cause.message
      })
    })
  )

  it.effect("runs a procedure that can change data only with --yes", () =>
    Effect.gen(function* () {
      const error = yield* runCli(["interrupt", "--any"], ["Interrupt"]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ConfirmationRequired)
      assert.strictEqual(
        error.message,
        "interrupt can change or delete data on the server. Run it again with --yes to go ahead."
      )
      assert.deepStrictEqual(yield* interrupts, [])
      yield* runCli(["interrupt", "--any", "--yes"], ["Interrupt"])
      assert.deepStrictEqual(yield* interrupts, [{}])
      // A read-only procedure has no --yes to give.
      yield* runCli(["get-system-stats"], ["GetSystemStats"])
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runCli(["get-system-stats", "--yes"], ["GetSystemStats"]))))
    })
  )

  it.effect("interrupts the prompt named, or any with --any, and nothing when given neither or both", () =>
    Effect.gen(function* () {
      yield* runCli(["interrupt", "--prompt-id", promptId, "--yes"], ["Interrupt"])
      yield* runCli(["interrupt", "--json", `{"promptId":"${promptId}"}`, "--yes"], ["Interrupt"])
      yield* runCli(["interrupt", "--any", "--yes"], ["Interrupt"])
      const sent = [{ prompt_id: promptId }, { prompt_id: promptId }, {}]
      assert.deepStrictEqual(yield* interrupts, sent)

      const refusals = [
        { args: [], shown: "Give promptId, or any to interrupt whatever runs" },
        { args: ["--no-any"], shown: "Give promptId, or any to interrupt whatever runs" },
        { args: ["--json", `{"promptId":""}`], shown: "Give promptId, or any to interrupt whatever runs" },
        { args: ["--prompt-id", promptId, "--any"], shown: "Give either promptId or any, not both" }
      ]
      for (const { args, shown } of refusals) {
        const error = yield* Effect.flip(runCli(["interrupt", ...args, "--yes"], ["Interrupt"]))
        assert.instanceOf(error, RpcCli.InvalidInput)
        assert.include(error.message, shown)
      }
      // An unset shell variable: ComfyUI takes an empty id for none, and would stop whatever runs.
      const unset = yield* Effect.flip(runCli(["interrupt", "--prompt-id", "", "--yes"], ["Interrupt"]))
      assert.instanceOf(unset, CliError.ShowHelp)
      assert.include(yield* stderr, "Give promptId, or any to interrupt whatever runs")
      assert.deepStrictEqual(yield* interrupts, sent)
    })
  )

  it.effect("takes a boolean field as a flag of its own", () =>
    Effect.gen(function* () {
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front"], both)
      const json = `{"workflow":${workflowJson},"front":true}`
      yield* runCli(["queue-prompt", "--json", json, "--no-front"], both)
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front", "false"], both)
      assert.deepStrictEqual(
        Array.map(yield* sentBodies, (body) => (Predicate.hasProperty(body, "front") ? body.front : undefined)),
        [true, false, false]
      )
    })
  )

  it.effect("shows a refused input as a message rather than an error to report", () =>
    Effect.gen(function* () {
      const invalidFlag = yield* runCli(["queue-prompt", "--workflow", "{"], both).pipe(Effect.flip)
      assert.instanceOf(invalidFlag, CliError.ShowHelp)
      assert.instanceOf(invalidFlag.errors[0], CliError.InvalidValue)
      assert.strictEqual(invalidFlag[Runtime.errorReported], false)
      assert.include(yield* stderr, "--workflow")

      const refusals = [
        { args: ["queue-prompt"], expose: both, shown: "queue-prompt: " },
        { args: ["interrupt", "--any"], expose: ["Interrupt"] as const, shown: "interrupt can change or delete data" }
      ]
      for (const { args, expose, shown } of refusals) {
        const error = yield* runCli(args, expose).pipe(Effect.flip)
        assert.strictEqual(error[Runtime.errorReported], false)
        assert.include(yield* stderr, shown)
      }
    })
  )

  it.effect("builds its client only for a command that sends a call", () =>
    Effect.gen(function* () {
      const built = yield* Ref.make(0)
      const cli = RpcCli.make(ComfyRpcs.ComfyRpcs, {
        name: "comfy",
        client: Effect.andThen(
          Ref.update(built, (count) => count + 1),
          client
        ),
        expose: ["GetSystemStats", "Interrupt"]
      })
      const run = (args: ReadonlyArray<string>) => Command.runWith(cli, { version: "0.0.0" })(args)
      yield* run(["--help"])
      yield* run(["interrupt", "--any"]).pipe(Effect.exit)
      assert.strictEqual(yield* Ref.get(built), 0)
      yield* run(["get-system-stats"])
      assert.strictEqual(yield* Ref.get(built), 1)
    })
  )

  it.effect("only adds subcommands for the exposed procedures", () =>
    Effect.gen(function* () {
      yield* runCli(["--help"], ["GetSystemStats"])
      const help = Array.join(
        Array.filter(yield* TestConsole.logLines, (line) => Predicate.isString(line)),
        "\n"
      )
      assert.isTrue(String.includes(help, "get-system-stats"))
      assert.isFalse(String.includes(help, "queue-prompt"))
    })
  )

  it.effect("sends its headers option with every call", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(Guarded, {
        name: "comfy",
        client: guardedClient,
        expose: ["GetSystemStats"],
        headers: Effect.succeed(authorization)
      })
      yield* Command.runWith(cli, { version: "0.0.0" })(["get-system-stats"])
      const [line] = yield* TestConsole.logLines
      assert.isTrue(Predicate.isString(line) && String.includes(line, "RTX 4090"))
    }).pipe(Effect.scoped)
  )

  it.effect("prints an error from the server's middleware like a declared one", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(Guarded, { name: "comfy", client: guardedClient, expose: ["GetSystemStats"] })
      const error = yield* Command.runWith(cli, { version: "0.0.0" })(["get-system-stats"]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const [line] = yield* TestConsole.errorLines
      assert.isTrue(Predicate.isString(line) && String.includes(line, '"Unauthorized"'))
    }).pipe(Effect.scoped)
  )
})

// Fields that would become flags the CLI already uses: its own, their
// one-letter aliases, and the `--no-` forms of the boolean ones.
class HelpRpcs extends RpcGroup.make(
  Rpc.make("Show", {
    payload: { help: Schema.String, h: Schema.String, v: Schema.String, noHelp: Schema.String, noYes: Schema.String }
  })
) {}

// A boolean field's `--no-` form, taken by another field.
class NegatedRpcs extends RpcGroup.make(
  Rpc.make("Show", { payload: { front: Schema.Boolean, noFront: Schema.String } }).annotate(Tool.Readonly, true)
) {}

// Names the CLI cannot use: tags and fields with no letter or digit, which
// kebab case leaves empty, a field named like the `--json` flag, and two tags
// with one command name.
class UnusableRpcs extends RpcGroup.make(
  Rpc.make("_"),
  Rpc.make("."),
  Rpc.make("models.list"),
  Rpc.make("models_list"),
  Rpc.make("Show", { payload: { _: Schema.String, "-": Schema.String, json: Schema.String } })
) {}

// The error a command dies with.
const definitionError = (exit: Exit.Exit<void, unknown>) => {
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
  assert.instanceOf(error, RpcCli.DefinitionError)
  return error
}

layer(
  Layer.mergeAll(
    HelpRpcs.toLayer({ Show: () => Effect.void }),
    NegatedRpcs.toLayer({ Show: () => Effect.void }),
    UnusableRpcs.toLayer({
      _: () => Effect.void,
      ".": () => Effect.void,
      "models.list": () => Effect.void,
      models_list: () => Effect.void,
      Show: () => Effect.void
    }),
    NodeServices.layer,
    TestConsole.layer
  )
)("RpcCli definitions", (it) => {
  it.effect("dies with a DefinitionError when a flag is reserved", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(HelpRpcs, {
        name: "show",
        client: RpcTest.makeClient(HelpRpcs, { flatten: true }),
        expose: ["Show"]
      })
      const exit = yield* Command.runWith(cli, { version: "0.0.0" })(["show"]).pipe(Effect.exit)
      assert.deepStrictEqual(definitionError(exit).problems, [
        'Show: field "help" would be --help, which the CLI reserves',
        'Show: field "h" would be --h, which the CLI reserves',
        'Show: field "v" would be --v, which the CLI reserves',
        'Show: field "noHelp" would be --no-help, which the CLI reserves',
        'Show: field "noYes" would be --no-yes, which the CLI reserves'
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("dies with a DefinitionError when a field takes a boolean's --no- form", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(NegatedRpcs, {
        name: "show",
        client: RpcTest.makeClient(NegatedRpcs, { flatten: true }),
        expose: ["Show"]
      })
      const exit = yield* Command.runWith(cli, { version: "0.0.0" })(["show"]).pipe(Effect.exit)
      assert.deepStrictEqual(definitionError(exit).problems, [
        'Show: fields "front" and "noFront" would both be --no-front'
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("dies with the DefinitionError when run without a command, though no procedure became one", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(UnusableRpcs, {
        name: "models",
        client: RpcTest.makeClient(UnusableRpcs, { flatten: true }),
        expose: ["_", "."]
      })
      const exit = yield* Command.runWith(cli, { version: "0.0.0" })([]).pipe(Effect.exit)
      assert.deepStrictEqual(definitionError(exit).problems, [
        '"_" would be a command with an empty name',
        '"." would be a command with an empty name'
      ])
    })
  )

  it.effect("reports empty and repeated names in its DefinitionError, not the Effect CLI's own error", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(UnusableRpcs, {
        name: "models",
        client: RpcTest.makeClient(UnusableRpcs, { flatten: true }),
        expose: ["_", ".", "models.list", "models_list", "Show"]
      })
      const exit = yield* Command.runWith(cli, { version: "0.0.0" })(["show"]).pipe(Effect.exit)
      // Two empty names are two problems, not also a clash.
      assert.deepStrictEqual(definitionError(exit).problems, [
        '"_" would be a command with an empty name',
        '"." would be a command with an empty name',
        'Show: field "_" would be a flag with an empty name',
        'Show: field "-" would be a flag with an empty name',
        'Show: field "json" would be --json, which the CLI reserves',
        '"models.list" and "models_list" would both be the command models-list'
      ])
    }).pipe(Effect.scoped)
  )
})

// Payloads of other shapes than a struct: a class, a union of objects and a
// value that is not an object.
class Point extends Schema.Class<Point, { readonly brand: unique symbol }>("Point")({
  x: Schema.Finite,
  y: Schema.Finite
}) {}

class ShapeRpcs extends RpcGroup.make(
  Rpc.make("Plot", { payload: Point, success: Schema.String }).annotate(Tool.Readonly, true),
  Rpc.make("Shout", { payload: Schema.String, success: Schema.String }).annotate(Tool.Readonly, true),
  Rpc.make("Find", {
    payload: Schema.Union([
      Schema.Struct({ by: Schema.Literal("id"), value: Schema.Int }),
      Schema.Struct({ by: Schema.Literal("name"), value: Schema.String, exact: Schema.optional(Schema.Boolean) })
    ]),
    success: Schema.Unknown
  }).annotate(Tool.Readonly, true),
  // Fields JSON writes as strings, and one that may be null.
  Rpc.make("Stamp", {
    payload: { at: Schema.DateTimeUtc, link: Schema.URL, count: Schema.BigInt, note: Schema.NullOr(Schema.String) },
    success: Schema.String
  }).annotate(Tool.Readonly, true),
  Rpc.make("Fetch", {
    payload: { noCache: Schema.Boolean },
    success: Schema.Boolean
  }).annotate(Tool.Readonly, true)
) {}

const ShapeHandlers = ShapeRpcs.toLayer({
  Plot: (point) => Effect.succeed(`${point.x},${point.y}`),
  Shout: (word) => Effect.succeed(String.toUpperCase(word)),
  Find: (query) => Effect.succeed(query),
  Stamp: ({ at, link, count, note }) =>
    Effect.succeed(`${DateTime.formatIso(at)} ${link.href} ${count} ${note === null ? "<null>" : `[${note}]`}`),
  Fetch: ({ noCache }) => Effect.succeed(noCache)
})

const shapes = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const cli = RpcCli.make(ShapeRpcs, {
      name: "shapes",
      client: RpcTest.makeClient(ShapeRpcs, { flatten: true }),
      expose: ["Plot", "Shout", "Find", "Stamp", "Fetch"]
    })
    yield* Command.runWith(cli, { version: "0.0.0" })(args)
  }).pipe(Effect.scoped)

layer(Layer.mergeAll(ShapeHandlers, NodeServices.layer, TestConsole.layer), { buildPerTest: true })(
  "RpcCli payloads",
  (it) => {
    it.effect("takes the fields of a class payload as flags, including negative numbers", () =>
      Effect.gen(function* () {
        yield* shapes(["plot", "--x", "1", "--y", "2"])
        yield* shapes(["plot", "--x", "-5", "--y", "-2.5"])
        assert.deepStrictEqual(yield* TestConsole.logLines, ['"1,2"', '"-5,-2.5"'])
      })
    )

    it.effect("takes the fields of every object of a union as flags", () =>
      Effect.gen(function* () {
        yield* shapes(["find", "--by", "id", "--value", "7"])
        yield* shapes(["find", "--by", "name", "--value", "fox", "--exact"])
        const found = yield* Effect.forEach(yield* TestConsole.logLines, (line) => parseJson(line))
        assert.deepStrictEqual(found, [
          { by: "id", value: 7 },
          { by: "name", value: "fox", exact: true }
        ])
        assert.instanceOf(yield* Effect.flip(shapes(["find", "--by", "id", "--value", "fox"])), RpcCli.InvalidInput)
      })
    )

    it.effect("takes a payload that is not an object as --json", () =>
      Effect.gen(function* () {
        yield* shapes(["shout", "--json", '"hi"'])
        assert.deepStrictEqual(yield* TestConsole.logLines, ['"HI"'])
      })
    )

    it.effect("takes a date, a URL, a bigint, null and empty strings as plain text", () =>
      Effect.gen(function* () {
        const base = [
          "stamp",
          "--at",
          "2024-05-01T12:00:00Z",
          "--link",
          "https://example.com/a",
          "--count",
          "9007199254740993"
        ]
        yield* shapes([...base, "--note", "kept"])
        yield* shapes([...base, "--note", "null"])
        yield* shapes([...base, "--note", ""])
        assert.deepStrictEqual(yield* TestConsole.logLines, [
          '"2024-05-01T12:00:00.000Z https://example.com/a 9007199254740993 [kept]"',
          '"2024-05-01T12:00:00.000Z https://example.com/a 9007199254740993 <null>"',
          '"2024-05-01T12:00:00.000Z https://example.com/a 9007199254740993 []"'
        ])
      })
    )

    it.effect("takes a no-prefixed boolean flag and its --no-no- negation", () =>
      Effect.gen(function* () {
        yield* shapes(["fetch", "--no-cache"])
        yield* shapes(["fetch", "--no-no-cache"])
        assert.deepStrictEqual(yield* TestConsole.logLines, ["true", "false"])
      })
    )
  }
)

// A field's description in each place it can be, and fields without one.
class SearchRpcs extends RpcGroup.make(
  Rpc.make("Search", {
    payload: {
      query: Schema.String.annotate({ description: "Words to look for" }),
      folder: Schema.String.pipe(Schema.annotateKey({ description: "Where to look" })),
      limit: Schema.optional(Schema.Int).annotate({ description: "How many to return" }),
      since: Schema.optional(Schema.DateTimeUtc.annotate({ description: "Nothing older than this" })),
      exact: Schema.optional(Schema.Boolean).annotate({ description: "Match whole words" }),
      tags: Schema.Array(Schema.String).annotate({ description: "Tags it must have" }),
      sortBy: Schema.optional(Schema.String),
      reverse: Schema.Boolean,
      skipIds: Schema.Array(Schema.Int)
    }
  }).annotate(Tool.Readonly, true)
) {}

layer(Layer.mergeAll(SearchRpcs.toLayer({ Search: () => Effect.void }), NodeServices.layer, TestConsole.layer))(
  "RpcCli help",
  (it) => {
    it.effect("describes each flag as its field is, or by the field's name", () =>
      Effect.gen(function* () {
        const cli = RpcCli.make(SearchRpcs, {
          name: "search",
          client: RpcTest.makeClient(SearchRpcs, { flatten: true }),
          expose: ["Search"]
        })
        yield* Command.runWith(cli, { version: "0.0.0" })(["search", "--help"])
        const help = Array.join(
          Array.filter(yield* TestConsole.logLines, (line) => Predicate.isString(line)),
          "\n"
        )
        const shown = Array.map(
          ["query", "folder", "limit", "since", "exact", "tags", "sort-by", "reverse", "skip-ids"],
          (flag) =>
            Option.getOrUndefined(
              Option.flatMap(String.match(help, new RegExp(`--${flag}(?: string)? {2,}(.*)`)), (found) =>
                Array.get(found, 1)
              )
            )
        )
        assert.deepStrictEqual(shown, [
          "Words to look for (required)",
          "Where to look (required)",
          "How many to return",
          "Nothing older than this",
          "Match whole words",
          "Tags it must have (one, or a JSON list, or @file, or @- for stdin) (required)",
          "sortBy",
          "reverse (required)",
          "skipIds (one, or a JSON list, or @file, or @- for stdin) (required)"
        ])
      }).pipe(Effect.scoped)
    )
  }
)

class ShowRpcs extends RpcGroup.make(
  Rpc.make("Show", {
    payload: {
      tags: Schema.optional(Schema.Array(Schema.String)),
      ids: Schema.optional(Schema.NonEmptyArray(Schema.Int)),
      either: Schema.optionalKey(Schema.Union([Schema.Array(Schema.String), Schema.Struct({ sides: Schema.Int })])),
      shape: Schema.optional(Schema.Struct({ sides: Schema.Int }))
    },
    success: Schema.Unknown
  }).annotate(Tool.Readonly, true),
  Rpc.make("Pair", { payload: { from: Schema.String, sortTo: Schema.String }, success: Schema.Unknown }).annotate(
    Tool.Readonly,
    true
  )
) {}

const ShowHandlers = ShowRpcs.toLayer({
  Show: (given) => Effect.succeed(given),
  Pair: (given) => Effect.succeed(given)
})

layer(Layer.mergeAll(ShowHandlers, NodeServices.layer, TestConsole.layer), { buildPerTest: true })(
  "flags of a JSON value",
  (it) => {
    // `$` stands for a folder with these files.
    const files = {
      "square.json": '{"sides":4}',
      "tags.json": '["a","b"]',
      "cut.json": '{"sides":',
      "all.json": '{"ids":[1]}'
    }
    const show = Effect.fnUntraced(function* (args: ReadonlyArray<string>, stdin = "") {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.makeTempDirectoryScoped()
      for (const [name, text] of Record.toEntries(files)) {
        yield* fs.writeFileString(path.join(folder, name), text)
      }
      const cli = RpcCli.make(ShowRpcs, {
        name: "shapes",
        client: RpcTest.makeClient(ShowRpcs, { flatten: true }),
        expose: ["Show", "Pair"]
      })
      yield* Command.runWith(cli, { version: "0.0.0" })(
        Array.map(args, (arg) => String.replace(arg, "$", `${folder}/`))
      ).pipe(
        Effect.provideServiceEffect(
          Stdio.Stdio,
          Effect.map(Stdio.Stdio, (stdio) => ({ ...stdio, stdin: Stream.make(new TextEncoder().encode(stdin)) }))
        )
      )
      return yield* parseJson((yield* TestConsole.logLines)[0])
    })
    const refused = (args: ReadonlyArray<string>) => Effect.flip(Effect.asVoid(show(args)))

    it.effect.each<readonly [args: ReadonlyArray<string>, given: unknown, stdin?: string]>([
      [["--tags", "fox"], { tags: ["fox"] }],
      [["--tags", "12"], { tags: ["12"] }],
      [["--tags", '["a", "b"]'], { tags: ["a", "b"] }],
      [["--tags", "@$tags.json"], { tags: ["a", "b"] }],
      [["--ids", "7"], { ids: [7] }],
      [["--either", "fox"], { either: ["fox"] }],
      [["--either", '{"sides":3}'], { either: { sides: 3 } }],
      [["--shape", '{"sides":3}'], { shape: { sides: 3 } }],
      [["--shape", "@$square.json"], { shape: { sides: 4 } }],
      [["--shape", "@-"], { shape: { sides: 5 } }, '{"sides":5}'],
      [["--json", "@$all.json", "--tags", "fox"], { ids: [1], tags: ["fox"] }]
    ])("%j", ([args, given, stdin]) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* show(["show", ...args], stdin), given)
      })
    )

    it.effect.each<readonly [args: ReadonlyArray<string>, says: RegExp]>([
      [["--shape", "@$missing.json"], /--shape: "@.*missing\.json".*File does not exist: .*missing\.json/],
      [["--shape", "@$cut.json"], /--shape: "@.*cut\.json".*valid JSON/],
      [["--tags", "[fox]"], /--tags: "\[fox\]".*valid JSON/],
      [["--tags", "fox,owl"], /--tags: "fox,owl".*valid JSON/],
      [["--tags", ""], /--tags\. .*valid JSON/],
      [["--ids", "seven"], /--ids: "seven".*a finite number/]
    ])("%j is refused by name", ([args, says]) =>
      Effect.gen(function* () {
        const error = yield* refused(["show", ...args])
        assert.instanceOf(error, CliError.ShowHelp)
        assert.match(error.errors[0]?.message ?? "", says)
      })
    )

    it.effect("names every flag that is missing, unless --json has its field", () =>
      Effect.gen(function* () {
        const none = yield* refused(["pair"])
        assert.strictEqual(none.message, "Missing --from, --sort-to")
        const one = yield* refused(["pair", "--json", '{"from":"a"}'])
        assert.strictEqual(one.message, "Missing --sort-to")
      })
    )
  }
)

layer(Layer.mergeAll(CountHandlers, NodeServices.layer, TestConsole.layer))("streaming procedures", (it) => {
  it.effect("print one line per element in the CLI", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(CountRpcs, { name: "count", client: countClient, expose: ["Count"] })
      yield* Command.runWith(cli, { version: "0.0.0" })(["count", "--to", "3"])
      assert.deepStrictEqual(yield* TestConsole.logLines, ["1", "2", "3"])
    }).pipe(Effect.scoped)
  )
})

// A client whose server is not there: every call fails with an RpcClientError.
const Unreachable = RpcClient.layerProtocolHttp({ url: "http://127.0.0.1:1/rpc" }).pipe(
  Layer.provide([FetchHttpClient.layer, RpcSerialization.layerJson])
)

const parseClientError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(RpcClientError.RpcClientError))
)

layer(Layer.mergeAll(Unreachable, NodeServices.layer, TestConsole.layer))("RpcCli without its server", (it) => {
  it.effect("prints the client's error to stderr and fails as for a declared one", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(ShapeRpcs, {
        name: "shapes",
        client: RpcClient.make(ShapeRpcs, { flatten: true }),
        expose: ["Shout"]
      })
      const error = yield* Command.runWith(cli, { version: "0.0.0" })(["shout", "--json", '"hi"']).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const printed = yield* parseClientError(yield* stderr)
      assert.instanceOf(printed.reason, HttpClientError.HttpClientErrorSchema)
      const { cause } = error
      assert.instanceOf(cause, RpcClientError.RpcClientError)
      assert.deepStrictEqual(yield* parseError(yield* stderr), { _tag: "RpcClientError", message: cause.message })
    })
  )
})

const runAssets = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Command.runWith(
      RpcCli.make(ComfyRpcs.ComfyRpcs, {
        name: "comfy",
        client,
        expose: ["UploadAsset", "ListAssets", "HasAssetHash", "UpdateAsset", "DeleteAsset"]
      }),
      { version: "0.0.0" }
    )(args)
  )

layer(AssetsEnv, { buildPerTest: true })("asset commands", (it) => {
  const lastLine = Effect.flatMap(TestConsole.logLines, (lines) => parseJson(lines.at(-1)))

  it.effect("take lists and metadata as JSON, print the asset, and delete only with --yes", () =>
    Effect.gen(function* () {
      const content = Base64.encode(FakeComfy.imageBytes)
      yield* runAssets(["upload-asset", "--content", content, "--filename", "cat.png", "--tags", '["input"]'])
      const { hash, id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String, hash: Schema.String }))(
        yield* lastLine
      )
      yield* runAssets(["has-asset-hash", "--hash", hash])
      assert.strictEqual(yield* lastLine, true)
      yield* runAssets(["update-asset", "--id", id, "--user-metadata", '{"rating":5}', "--yes"])
      yield* runAssets(["list-assets", "--tags-all", '["input"]', "--limit", "5"])
      const listed = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ assets: Schema.Array(Schema.Struct({ id: Schema.String, userMetadata: Schema.Unknown })) })
      )(yield* lastLine)
      assert.deepStrictEqual(listed, { assets: [{ id, userMetadata: { rating: 5 } }] })

      assert.instanceOf(yield* Effect.flip(runAssets(["delete-asset", "--id", id])), RpcCli.ConfirmationRequired)
      yield* runAssets(["delete-asset", "--id", id, "--yes"])
      assert.instanceOf(yield* Effect.flip(runAssets(["delete-asset", "--id", id, "--yes"])), RpcCli.ProcedureFailed)
      assert.include(yield* stderr, "AssetNotFound")
    })
  )
})

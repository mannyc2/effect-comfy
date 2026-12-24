import { Array, String } from "effect"
import { RuleTester } from "oxlint/plugins-dev"
import { describe, it } from "vitest"
import { NodeCodegen } from "../../packages/effect-comfy/src/graph/index.ts"
import { NodeSpec } from "../../packages/effect-comfy/src/workflow/index.ts"
import plugin from "./plugin.ts"

RuleTester.describe = describe
RuleTester.it = it

const tester = new RuleTester({ languageOptions: { sourceType: "module" } })

// A module the code generator writes from a server's names and text that hold invisible characters.
const generated = NodeCodegen.generate({
  "Join\u{200D}er": {
    classType: "Join\u{200D}er",
    displayName: "Join\u{2060}er",
    description: "Right\u{202E}to left",
    module: "nodes",
    outputNode: false,
    inputs: [
      {
        name: "\u{3164}",
        required: true,
        forceInput: false,
        tooltip: "Tagged x\u{E0041}",
        spec: NodeSpec.InputSpec.cases.Combo.make({ options: ["fast\u{FE0F}", "slow"], control: false })
      }
    ],
    hidden: [],
    outputs: [{ name: "OUT\u{200C}", type: "IMAGE", isList: false }]
  }
}).source

const imports = `import { Array, Effect, Match, Option, Predicate, pipe } from "effect"\n`

// String functions that, given these first arguments, give back a function:
// duals called data-last, and the curried `normalize` and `toLocale...`.
const curriedStrings: ReadonlyArray<readonly [name: string, firstArguments: string]> = [
  ["substring", "1"],
  ["indexOf", '"."'],
  ["lastIndexOf", '"."'],
  ["normalize", ""],
  ["toLocaleLowerCase", '"tr"'],
  ["toLocaleUpperCase", '"tr"'],
  ["localeCompare", '"a"']
]

// A tagged union and a tagged enum, declared as the repo declares them.
const tagged = `import { Array, Data, Effect, Schema, pipe } from "effect"
const Shape = Schema.TaggedUnion({ Circle: { radius: Schema.Number }, Square: { side: Schema.Number } })
const Step = Data.taggedEnum()
const shapes = [Shape.cases.Circle.make({ radius: 1 })]
`

// Functions that take their data first both when they give back a function of
// an effect and when they take the effect too: `withPermit(lock)(effect)` and
// `withPermit(lock, effect)`.
const dataFirstModules = 'import { Array, FiberMap, FiberSet, Semaphore } from "effect"\n'
const takesDataFirstTwice = Array.map(
  ["FiberSet.run(set)(effect)", "Semaphore.withPermit(lock)(effect)", 'FiberMap.run(map, "k")(effect)'],
  (call) => dataFirstModules + call
)

// A tagged enum and a tagged union whose types are declared first, under the same names.
const typedFirst = `import { Array, Data, Schema } from "effect"
type Place = Data.TaggedEnum<{ Done: {}; Queued: { readonly at: number } }>
const Place = Data.taggedEnum<Place>()
type Shape = typeof Shape.Type
const Shape = Schema.TaggedUnion({ Circle: { radius: Schema.Number } })
`

// A file of TypeScript, which can declare types and wrap a lookup in a cast or an assertion.
const typescript = "lookup.ts"

// A file among the fixtures, so that its relative imports name them.
const fixture = `${import.meta.dirname}/fixtures/Probe.ts`

tester.run("no-point-free", plugin.rules["no-point-free"], {
  valid: [
    imports + "Effect.map(Effect.succeed(1), (n) => n + 1)",
    imports + "Array.filter([1, 'a'], (value) => Predicate.isString(value))",
    // pipe takes transformations, and Effect.fn its pipeables, point-free.
    imports + "pipe(Effect.succeed(1), Effect.orDie)",
    imports + "Effect.succeed(1).pipe(Effect.asVoid)",
    imports + 'Effect.fn("f")(function* () {}, Effect.orDie)',
    // Values, classes and shorthand service members are not callbacks.
    imports + "Effect.as(Effect.succeed(1), Effect.void)",
    imports + "class Tag {}\nEffect.provideService(Tag, 1)",
    imports + "const run = (n) => n\nconst service = { run }\nEffect.succeed({ run })",
    imports + "const bytes = new TextEncoder().encode('a')\nArray.append([], bytes)",
    // Match's patterns are values.
    imports + "Match.value(1).pipe(Match.when(Match.number, (n) => n), Match.orElse(() => 0))",
    // A barrel's namespaces are modules, and its upper-case exports schemas or classes.
    imports + 'import { ComfySchema } from "effect-comfy"\nEffect.map(Effect.succeed("1"), ComfySchema.PromptId)',
    // A String function that takes its data first gives back a string.
    'import { trim } from "effect/String"\nimport { Array } from "effect"\nArray.append([], trim(" a "))',
    // A dual called data-first gives back its result, not a function.
    'import { Array, Option, Record, String } from "effect"\nArray.append([], String.split("a,b", ","))',
    'import { Array, Option, Record, String } from "effect"\nArray.append([], Record.get({ a: 1 }, "a"))',
    'import { Array, Option, Record, String } from "effect"\nArray.append([], Option.getOrElse(Option.none(), () => 0))',
    // The arguments of pipe, of .pipe and the pipeables after an Effect.fn body are data-last calls by design.
    'import { Array, String, pipe } from "effect"\npipe("a,b", String.split(","), Array.map((s) => s.length))',
    'import { Effect, Option } from "effect"\nEffect.succeed(Option.none()).pipe(Effect.map((o) => Option.getOrElse(o, () => 0)), Effect.as(1))',
    'import { Effect } from "effect"\nEffect.fn("f")(function* () {}, Effect.catchTag("X", () => Effect.void), Effect.orDie)',
    // A data-last call that is called at once, or kept and called, is not passed point-free.
    'import { String } from "effect"\nconst parts = String.split(",")("a,b")\nconst first = String.at(0)\nfirst("a")',
    // catchTag takes three arguments both data-last (with orElse) and data-first, so three tell nothing.
    'import { Array, Effect } from "effect"\nArray.map([Effect.void], Effect.catchTag(Effect.void, "X", () => Effect.void))',
    // A tagged union's guards and constructors called, its match called data-first or in a pipe.
    tagged + "Array.filter(shapes, (shape) => Shape.guards.Circle(shape))",
    tagged + "Array.append([], Shape.cases.Circle.make({ radius: 2 }))\nArray.append([], Step.Done())",
    tagged + "Array.append([], Shape.match(shapes[0], { Circle: () => 1, Square: () => 2 }))",
    tagged + "pipe(shapes[0], Shape.match({ Circle: () => 1, Square: () => 2 }))",
    // Its cases are schemas, and its tag a value.
    tagged + "Array.append([], Shape.cases.Circle)\nArray.append([], Shape.tag)",
    // Something that only looks like one is not known to be one.
    'import { Array } from "effect"\nconst Shape = { guards: { Circle: (u) => true } }\nArray.filter([], Shape.guards.Circle)',
    // Called at once, what these give back is not passed point-free.
    ...takesDataFirstTwice,
    // An exported Order is passed as a value, as Effect's own are; so are a number and a const
    // declared next to a function.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport { byLength, limit, none } from "./functions.ts"\nArray.sort([], byLength)\nArray.append([], limit)\nArray.append([], none)'
    },
    // An import of a file that is not there tells nothing, and breaks nothing.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport * as Missing from "./missing.ts"\nimport { Shape, helper } from "./missing.ts"\nArray.map([], Missing.helper)\nArray.map([], helper)\nArray.filter([], Shape.guards.Circle)'
    }
  ],
  invalid: [
    // A tagged union's members that are functions, and calls of them that give back one.
    {
      code: tagged + "Array.filter(shapes, Shape.guards.Circle)",
      errors: [{ message: /such as \(x\) => Shape\.guards\.Circle\(x\), not Shape\.guards\.Circle point-free/ }]
    },
    {
      code: tagged + "Effect.repeat(Effect.succeed(shapes[0]), { until: Shape.guards.Square })",
      errors: [{ message: /Shape\.guards\.Square point-free/ }]
    },
    {
      code: tagged + 'Array.filter(shapes, Shape.isAnyOf(["Circle"]))',
      errors: [{ message: /such as \(x\) => Shape\.isAnyOf\(\.\.\.\)\(x\)/ }]
    },
    {
      code: tagged + "Array.map(shapes, Shape.match({ Circle: () => 1, Square: () => 2 }))",
      errors: [{ message: /such as \(x\) => Shape\.match\(x, \.\.\.\)/ }]
    },
    {
      code: tagged + "Array.map(shapes, Shape.matchOrElse({ Circle: () => 1 }, () => 0))",
      errors: [{ message: /such as \(x\) => Shape\.matchOrElse\(x, \.\.\.\)/ }]
    },
    {
      code: tagged + "const area = Shape.match({ Circle: () => 1, Square: () => 2 })\nArray.map(shapes, area)",
      errors: [{ message: /area point-free/ }]
    },
    {
      code: tagged + "Array.map([{ radius: 1 }], Shape.cases.Circle.make)\nArray.map([{ radius: 1 }], Shape.make)",
      errors: [{ message: /Shape\.cases\.Circle\.make point-free/ }, { message: /Shape\.make point-free/ }]
    },
    {
      code: 'import { Array, Schema } from "effect"\nconst Shape = Schema.Union([Schema.TaggedStruct("Circle", {}), Schema.TaggedStruct("Square", {})]).pipe(Schema.toTaggedUnion("_tag"))\nArray.filter([], Shape.guards.Circle)',
      errors: [{ message: /Shape\.guards\.Circle point-free/ }]
    },
    // A tagged enum's constructors, `$is` and `$match`.
    {
      code:
        tagged +
        'Array.map([], Step.Done)\nArray.filter([], Step.$is("Done"))\nArray.map([], Step.$match({ Done: () => 1 }))',
      errors: [
        { message: /Step\.Done point-free/ },
        { message: /such as \(x\) => Step\.\$is\(\.\.\.\)\(x\)/ },
        { message: /such as \(x\) => Step\.\$match\(x, \.\.\.\)/ }
      ]
    },
    // Exported by the library, read through the namespaces of its packages' entry points, which
    // the rule finds by their `package.json`: a tagged union, a function, and one an `export`
    // list passes on.
    {
      code: 'import { Array, Effect } from "effect"\nimport { ComfySchema } from "effect-comfy"\nimport { PoolSchema } from "effect-comfy/pool"\nimport { RpcMcp } from "effect-comfy/mcp"\nimport { PngMetadata } from "effect-comfy/workflow"\nArray.filter([], ComfySchema.RunEvent.guards.Preview)\nArray.map([], ComfySchema.TemplateSource.cases.Inline.make)\nArray.filter([], PoolSchema.BackendHealth.guards.Healthy)\nEffect.flatMap(Effect.succeed(new Uint8Array()), PngMetadata.workflow)\nArray.map([], RpcMcp.toolName)',
      errors: [
        { message: /ComfySchema\.RunEvent\.guards\.Preview point-free/ },
        { message: /ComfySchema\.TemplateSource\.cases\.Inline\.make point-free/ },
        { message: /PoolSchema\.BackendHealth\.guards\.Healthy point-free/ },
        { message: /PngMetadata\.workflow point-free/ },
        { message: /RpcMcp\.toolName point-free/ }
      ]
    },
    // A tagged union or enum exported by one of the repo's files, imported by name.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport { Shape, Step } from "./tagged.ts"\nArray.filter([], Shape.guards.Circle)\nArray.map([], Step.Done)',
      errors: [{ message: /Shape\.guards\.Circle point-free/ }, { message: /Step\.Done point-free/ }]
    },
    // A union piped through `Schema.toTaggedUnion`, on one line or over several, as oxfmt writes
    // it, or by `pipe` called as a function.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport { Annotated, Piped, RunEvent, Short } from "./tagged.ts"\nArray.filter([], Short.guards.Started)\nArray.filter([], RunEvent.guards.Started)\nArray.filter([], Annotated.guards.Started)\nArray.filter([], Piped.guards.Started)',
      errors: [
        { message: /Short\.guards\.Started point-free/ },
        { message: /RunEvent\.guards\.Started point-free/ },
        { message: /Annotated\.guards\.Started point-free/ },
        { message: /Piped\.guards\.Started point-free/ }
      ]
    },
    // One whose comment follows a regex literal that holds a backtick.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport * as Tagged from "./tagged.ts"\nArray.filter([], Tagged.Commented.guards.Started)',
      errors: [{ message: /Tagged\.Commented\.guards\.Started point-free/ }]
    },
    // An exported arrow whose type parameters nest or start on their own line, a function, and
    // one built by `Effect.fn` or by a call of Effect's that gives back a function.
    {
      filename: fixture,
      code: 'import { Array, Effect } from "effect"\nimport * as Functions from "./functions.ts"\nArray.map([], Functions.link)\nArray.map([], Functions.combo)\nEffect.flatMap(Effect.void, Functions.firstOr)\nArray.map([], Functions.declared)\nEffect.flatMap(Effect.void, Functions.traced)\nArray.map([], Functions.decode)\nArray.map([], Functions.decodeGeneric)\nArray.map([], Functions.callable)',
      errors: [
        { message: /Functions\.link point-free/ },
        { message: /Functions\.combo point-free/ },
        { message: /Functions\.firstOr point-free/ },
        { message: /Functions\.declared point-free/ },
        { message: /Functions\.traced point-free/ },
        { message: /Functions\.decode point-free/ },
        { message: /Functions\.decodeGeneric point-free/ },
        { message: /Functions\.callable point-free/ }
      ]
    },
    // Arrows whose defaults hold a bracket or a comparison, a second declarator, a name outside ASCII.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport { café, matches, positive, twice } from "./functions.ts"\nArray.filter([], matches)\nArray.filter([], positive)\nArray.map([], twice)\nArray.map([], café)',
      errors: [
        { message: /matches point-free/ },
        { message: /positive point-free/ },
        { message: /twice point-free/ },
        { message: /café point-free/ }
      ]
    },
    // Passed on by `export { … }` lists, with or without `from`, or by `export *`.
    {
      filename: fixture,
      code: 'import { Array } from "effect"\nimport * as Reexports from "./reexports.ts"\nimport { parse, twice } from "./reexports.ts"\nArray.map([], Reexports.helper)\nArray.map([], Reexports.renamed)\nArray.map([], parse)\nArray.map([], twice)\nArray.filter([], Reexports.Shape.guards.Circle)',
      errors: [
        { message: /Reexports\.helper point-free/ },
        { message: /Reexports\.renamed point-free/ },
        { message: /parse point-free/ },
        { message: /twice point-free/ },
        { message: /Reexports\.Shape\.guards\.Circle point-free/ }
      ]
    },
    // Or read through a namespace that a barrel, imported by its path, exports.
    {
      filename: fixture,
      code: 'import { Array, Effect } from "effect"\nimport { Functions, Tagged } from "./index.ts"\nArray.filter([], Tagged.Shape.guards.Circle)\nEffect.flatMap(Effect.void, Functions.firstOr)',
      errors: [{ message: /Tagged\.Shape\.guards\.Circle point-free/ }, { message: /Functions\.firstOr point-free/ }]
    },
    // A function of a module that an entry point of Effect's holds, imported by its own path.
    {
      code: 'import { Effect } from "effect"\nimport { toURL } from "effect/http/HttpServerRequest"\nimport * as Request from "effect/http/HttpServerRequest"\nEffect.map(Effect.void, toURL)\nEffect.map(Effect.void, Request.toURL)',
      errors: [{ message: /toURL point-free/ }, { message: /Request\.toURL point-free/ }]
    },
    {
      code: 'import { Array } from "effect"\nimport { ChildProcess } from "effect/process"\nArray.map([], ChildProcess.make)',
      errors: [{ message: /ChildProcess\.make point-free/ }]
    },
    {
      code: imports + "Array.filter([1, 'a'], Predicate.isString)",
      errors: [{ message: /Predicate\.isString point-free/ }]
    },
    {
      code: imports + 'Effect.catchTag(Effect.fail(1), "X", Effect.die)',
      errors: [{ message: /Effect\.die point-free/ }]
    },
    {
      code: imports + "const double = (n) => n * 2\nArray.map([1], double)",
      errors: [{ message: /double point-free/ }]
    },
    {
      code: imports + "function double(n) { return n * 2 }\nEffect.map(Effect.succeed(1), double)",
      errors: [{ message: /double point-free/ }]
    },
    {
      code: imports + 'const go = Effect.fn("go")(function* () {})\nEffect.flatMap(Effect.succeed(1), go)',
      errors: [{ message: /go point-free/ }]
    },
    {
      code: imports + "Option.match(Option.none(), { onNone: () => 0, onSome: Option.some })",
      errors: [{ message: /Option\.some point-free/ }]
    },
    {
      code: imports + "Array.map(['1'], Number)",
      errors: [{ message: /Number point-free/ }]
    },
    // A curried String function given its first arguments is a function.
    ...Array.map(curriedStrings, ([name, firstArguments]) => ({
      code: `import { Array, String } from "effect"\nArray.map(["a.b"], String.${name}(${firstArguments}))`,
      errors: [{ message: new RegExp(`String\\.${name}\\(\\.\\.\\.\\) point-free`) }]
    })),
    // The same, imported by name from `effect/String`, under its own name or another.
    ...Array.map(curriedStrings, ([name, firstArguments]) => ({
      code: `import { ${name} as f } from "effect/String"\nimport { Array } from "effect"\nArray.map(["a.b"], f(${firstArguments}))`,
      errors: [{ message: /f\(\.\.\.\) point-free/ }]
    })),
    {
      code: 'import { substring } from "effect/String"\nimport { Array } from "effect"\nArray.map(["a"], substring(1))',
      errors: [{ message: /substring\(\.\.\.\) point-free/ }]
    },
    {
      // Through a const it was built into.
      code: 'import { normalize } from "effect/String"\nimport { Array } from "effect"\nconst f = normalize()\nArray.map(["a"], f)',
      errors: [{ message: /f point-free/ }]
    },
    {
      // Through a const it was built into.
      code: 'import { Array, String } from "effect"\nconst f = String.normalize()\nArray.map(["a"], f)',
      errors: [{ message: /f point-free/ }]
    },
    {
      // From a submodule's own entry point, `effect/String`.
      code: 'import * as S from "effect/String"\nimport { Array } from "effect"\nArray.map(["a"], S.normalize())',
      errors: [{ message: /S\.normalize\(\.\.\.\) point-free/ }]
    },
    // A dual called data-last gives back a function, in every module of Effect's the repo imports.
    ...Array.map(
      [
        ["String", "split", '","'],
        ["String", "at", "0"],
        ["String", "replace", '"a", "b"'],
        ["Array", "map", "(n) => n + 1"],
        ["Record", "get", '"a"'],
        ["Option", "getOrElse", "() => 0"],
        ["Option", "match", "{ onNone: () => 0, onSome: (n) => n }"],
        ["Effect", "as", "1"],
        ["Effect", "catchTag", '"X", () => Effect.void']
      ] as const,
      ([module, name, firstArguments]) => ({
        code: `import { ${Array.join(Array.dedupe(["Array", module]), ", ")} } from "effect"\nArray.map([], ${module}.${name}(${firstArguments}))`,
        errors: [{ message: new RegExp(`such as \\(x\\) => ${module}\\.${name}\\(x, \\.\\.\\.\\)`) }]
      })
    ),
    {
      // A curried function has no data-first form, so the lambda calls what it gives back.
      code: 'import { Array, String } from "effect"\nArray.map(["a"], String.toLocaleLowerCase("tr"))',
      errors: [{ message: /such as \(x\) => String\.toLocaleLowerCase\(\.\.\.\)\(x\)/ }]
    },
    // Nor has one whose data comes first in both forms: the effect goes after it.
    ...Array.map(
      [
        ["FiberSet.run", "set"],
        ["Semaphore.withPermit", "lock"],
        ["FiberMap.run", 'map, "k"']
      ] as const,
      ([name, firstArguments]) => ({
        code: `${dataFirstModules}Array.map(effects, ${name}(${firstArguments}))`,
        errors: [
          { message: new RegExp(`such as \\(x\\) => ${String.replace(name, ".", "\\.")}\\(\\.\\.\\.\\)\\(x\\)`) }
        ]
      })
    ),
    // A tagged value declared after a type of the same name.
    {
      code: typedFirst + 'Array.filter([], Place.$is("Done"))\nArray.filter([], Shape.guards.Circle)',
      filename: typescript,
      errors: [
        { message: /such as \(x\) => Place\.\$is\(\.\.\.\)\(x\)/ },
        { message: /Shape\.guards\.Circle point-free/ }
      ]
    },
    {
      // Schema.is is `typeof SchemaParser.is`, declared in another file.
      code: 'import { Array, Schema } from "effect"\nArray.filter([1], Schema.is(Schema.Number))',
      errors: [{ message: /Schema\.is\(\.\.\.\) point-free/ }]
    },
    {
      code: 'import { Effect, Schema } from "effect"\nEffect.flatMap(Effect.succeed("1"), Schema.decodeUnknownEffect(Schema.Number))',
      errors: [{ message: /Schema\.decodeUnknownEffect\(\.\.\.\) point-free/ }]
    },
    {
      // A module of another entry point.
      code: 'import { HttpClient, HttpClientRequest } from "effect/http"\nHttpClient.mapRequest(client, HttpClientRequest.prependUrl("/api"))',
      errors: [{ message: /HttpClientRequest\.prependUrl\(\.\.\.\) point-free/ }]
    },
    {
      // Imported by name from its module, and through a const it was built into.
      code: 'import { getOrElse } from "effect/Option"\nimport { Effect } from "effect"\nconst orZero = getOrElse(() => 0)\nEffect.map(Effect.succeedNone, orZero)',
      errors: [{ message: /orZero point-free/ }]
    },
    {
      // Inside pipe, a callback is still a callback.
      code: 'import { Array, String, pipe } from "effect"\npipe(["a,b"], Array.map(String.split(",")))',
      errors: [{ message: /String\.split\(\.\.\.\) point-free/ }]
    },
    {
      code: imports + "const add = (a) => (b) => a + b\nArray.map([1], add(1))",
      errors: [{ message: /add\(\.\.\.\) point-free/ }]
    },
    {
      code: 'import { flow } from "effect"\nflow((n) => n, (n) => n)',
      errors: [{ message: /flow/ }]
    },
    {
      code: 'import { flow as compose } from "effect/Function"\ncompose((n) => n, (n) => n)',
      errors: [{ message: /flow/ }]
    },
    {
      code: 'import { Function } from "effect"\nFunction.flow((n) => n, (n) => n)',
      errors: [{ message: /flow/ }]
    }
  ]
})

const strings = 'import { Array, Context, Effect, Layer, Record, Schema, String, pipe } from "effect"\n'

// The message of `data-first` for a dual called by `name`.
const calledDataLast = (name: string) => {
  const escaped = String.replace(name, /[$.]/gu, "\\$&")
  return new RegExp(`Call ${escaped} with its data first, ${escaped}\\(data, \\.\\.\\.\\)`)
}

tester.run("data-first", plugin.rules["data-first"], {
  valid: [
    strings + 'String.endsWith(name, ".png")',
    // In a pipe, or kept to call later, the data-last form is what is wanted.
    strings + 'pipe(name, String.endsWith(".png"))',
    strings + 'const isPng = String.endsWith(".png")',
    // Curried, with no form that takes the data first.
    strings + 'String.normalize("NFC")(name)',
    strings + 'String.toLocaleLowerCase("tr")(name)',
    strings + "Schema.decodeUnknownSync(schema)(input)",
    // Both forms take the tag first: no dual.
    strings + "Layer.effect(Tag)(effect)",
    strings + "Layer.succeed(Tag)(service)",
    // `Effect.fn` gives back a function its types do not show, and a class maker takes no argument.
    strings + 'Effect.fn("name")(function* () {})',
    strings + 'Context.Service()("Tag")',
    // Arguments spread, or more than the data, cannot be moved.
    strings + "String.endsWith(...suffixes)(name)",
    strings + 'String.endsWith(".png")(...names)',
    strings + 'String.endsWith(".png")(name, other)',
    strings + 'String.endsWith(".png")?.(name)',
    strings + 'String.endsWith?.(".png")(name)',
    // Not Effect's.
    'const String = { endsWith: (suffix) => (name) => true }\nString.endsWith(".png")(name)',
    'import { endsWith } from "./mine.ts"\nendsWith(".png")(name)',
    // Both forms take the data first, and the effect last: no dual called data-last.
    ...takesDataFirstTwice
  ],
  invalid: [
    {
      code: strings + 'String.endsWith(".png")(name)',
      output: strings + 'String.endsWith(name, ".png")',
      errors: [{ message: calledDataLast("String.endsWith") }]
    },
    {
      code: strings + "String.slice(0, -1)(name)",
      output: strings + "String.slice(name, 0, -1)",
      errors: [{ message: calledDataLast("String.slice") }]
    },
    // One argument is a whole call too, `String.slice(name)`, but a call of
    // what it gives back is the data-last one.
    {
      code: strings + "String.slice(1)(name)",
      output: strings + "String.slice(name, 1)",
      errors: [{ message: calledDataLast("String.slice") }]
    },
    {
      code: strings + 'String.replace("a", /* with */ "b")(names[0])',
      output: strings + 'String.replace(names[0], "a", /* with */ "b")',
      errors: [{ message: calledDataLast("String.replace") }]
    },
    {
      code: strings + "Array.map((n) => n + 1)(numbers)",
      output: strings + "Array.map(numbers, (n) => n + 1)",
      errors: [{ message: calledDataLast("Array.map") }]
    },
    {
      code: strings + 'String.endsWith(".png")((first, second))',
      output: strings + 'String.endsWith((first, second), ".png")',
      errors: [{ message: calledDataLast("String.endsWith") }]
    },
    {
      code: 'import { endsWith as ends } from "effect/String"\nends(".png")(name)',
      output: 'import { endsWith as ends } from "effect/String"\nends(name, ".png")',
      errors: [{ message: calledDataLast("ends") }]
    },
    {
      code: tagged + "Shape.match({ Circle: () => 1, Square: () => 2 })(shapes[0])",
      output: tagged + "Shape.match(shapes[0], { Circle: () => 1, Square: () => 2 })",
      errors: [{ message: calledDataLast("Shape.match") }]
    },
    {
      code: tagged + 'Step.$match({ Done: () => "done" })(step)',
      output: tagged + 'Step.$match(step, { Done: () => "done" })',
      errors: [{ message: calledDataLast("Step.$match") }]
    },
    // The text between each call's own parentheses moves whole: an argument in
    // parentheses, a comment before the data or after the last argument, a
    // comma after the last argument or the data.
    {
      code: strings + 'String.replace("a", ("b"))(s)',
      output: strings + 'String.replace(s, "a", ("b"))',
      errors: [{ message: calledDataLast("String.replace") }]
    },
    {
      code: strings + 'String.replace(("a"), "b")(s)',
      output: strings + 'String.replace(s, ("a"), "b")',
      errors: [{ message: calledDataLast("String.replace") }]
    },
    {
      code: strings + 'String.includes("x" /* needle */)(/* haystack */ s)',
      output: strings + 'String.includes(/* haystack */ s, "x" /* needle */)',
      errors: [{ message: calledDataLast("String.includes") }]
    },
    {
      code: strings + 'String.includes("x",)(s,)',
      output: strings + 'String.includes(s, "x")',
      errors: [{ message: calledDataLast("String.includes") }]
    },
    {
      code: strings + 'String.includes(\n  "x", // needle\n)(\n  s // haystack\n)',
      output: strings + 'String.includes(\n  s // haystack\n, \n  "x" // needle\n)',
      errors: [{ message: calledDataLast("String.includes") }]
    },
    // Type arguments of the data-last form are not the data-first form's.
    {
      code: strings + "Effect.map<number, string>((n) => `${n}`)(effect)",
      output: null,
      errors: [{ message: calledDataLast("Effect.map") }],
      filename: typescript
    },
    // Moved in front, data that does something would run before arguments
    // that do something too: reported, but left to be rewritten by hand.
    {
      code: strings + "String.includes(f())(g())",
      output: null,
      errors: [{ message: calledDataLast("String.includes") }]
    },
    {
      code: strings + "function* run() { String.includes(yield* needle)(yield* haystack) }",
      output: null,
      errors: [{ message: calledDataLast("String.includes") }]
    },
    {
      code: strings + "String.includes(found = x)(i++)",
      output: null,
      errors: [{ message: calledDataLast("String.includes") }]
    },
    // Data that does something, in each way an expression can, moved in front
    // of an argument it could change, a name declared nowhere.
    ...Array.map(
      [
        "String.includes(name)(f())",
        "String.includes(name)(new Text())",
        "function* run() { String.includes(name)(yield needle) }",
        "async function run() { String.includes(name)(await needle) }",
        "String.includes(name)(found = needle)",
        "String.includes(name)(count++)",
        "String.includes(name)(tag`needle`)",
        'String.includes(name)(import("./needle.ts"))',
        "String.includes(name)(delete box.needle)"
      ],
      (code) => ({
        code: strings + code,
        output: null,
        errors: [{ message: calledDataLast("String.includes") }]
      })
    ),
    // One side does something, and the other could give something else after
    // it: a `let`, a parameter assigned again, a member, a name declared
    // nowhere, or a name turned into a string or a number, which calls its
    // `toString` or `valueOf`.
    ...Array.map(
      [
        "let n = 1\nString.slice(0, n)(f())",
        "function cut(n) { n++; return String.slice(0, n)(f()) }",
        "String.slice(0, options.n)(f())",
        "String.includes(f())(name)",
        "String.includes(`${f()}`)(`a${name}`)",
        "const n = 1\nString.slice(0, -n)(f())",
        "const n = 1\nString.slice(0, +n)(f())",
        "const name = 1\nString.includes(`x${name}`)(f())",
        'let k = "a"\nRecord.get(f())({ [k]: 1 })',
        'const k = "a"\nRecord.get(f())({ [k]: 1 })'
      ],
      (code) => ({
        code: strings + code,
        output: null,
        errors: [{ message: /with its data first/ }]
      })
    ),
    // Reading a member can run a getter, which could change what the other
    // side reads: so a member read is something done, like a call.
    ...Array.map(
      ["String.slice(o.i)(o.next)", "String.slice(o.i)(f())", "let n = 1\nString.slice(n)(o.next)"],
      (code) => ({
        code: strings + code,
        output: null,
        errors: [{ message: /with its data first/ }]
      })
    ),
    // A named import reads the export live, so it is stable only when the
    // export is a `const` or a function the plugin can see; anything else, a
    // `let`, a name Effect does not export or a file that is not there, could
    // change.
    ...Array.map(
      [
        'import { bump, counter } from "./live.ts"\nString.slice(counter)(bump())',
        'import { Nothing } from "effect"\nString.slice(Nothing)(f())',
        'import { n } from "./missing.ts"\nString.slice(n)(f())',
        'import { n } from "elsewhere"\nString.slice(n)(f())'
      ],
      (code) => ({
        filename: fixture,
        code: strings + code,
        output: null,
        errors: [{ message: /with its data first/ }]
      })
    ),
    // Only one side does something, and nothing it does can change the other:
    // literals, a template, a sign or an array of them, a function, whose body
    // runs later, a `const`, or a parameter never assigned.
    {
      code: strings + 'function* run() { String.replace(/^ws/, "http")(yield* url) }',
      output: strings + 'function* run() { String.replace(yield* url, /^ws/, "http") }',
      errors: [{ message: calledDataLast("String.replace") }]
    },
    {
      code: strings + "Array.map((n) => f(n))(g())",
      output: strings + "Array.map(g(), (n) => f(n))",
      errors: [{ message: calledDataLast("Array.map") }]
    },
    {
      code: strings + "const n = 1\nString.slice(0, -1)(f())\nString.slice(n, ~1)(f())",
      output: strings + "const n = 1\nString.slice(f(), 0, -1)\nString.slice(f(), n, ~1)",
      errors: [{ message: calledDataLast("String.slice") }, { message: calledDataLast("String.slice") }]
    },
    // `!`, `typeof` and `void` call nothing of what they are given.
    {
      code: strings + "const n = 1\nArray.append(f())([!n, typeof n, void n])",
      output: strings + "const n = 1\nArray.append([!n, typeof n, void n], f())",
      errors: [{ message: calledDataLast("Array.append") }]
    },
    // A const, a function declaration, a namespace, of this repo or of a
    // package the plugin cannot read, or one of Effect's own, imported, and a
    // parameter never assigned.
    {
      filename: fixture,
      code:
        strings +
        'import { declared, limit } from "./functions.ts"\nimport * as Live from "./live.ts"\nimport * as Other from "elsewhere"\nfunction cut(m) { return String.slice(limit, m)(f()) }\nArray.append(f())([declared, Live, Other, pipe])',
      output:
        strings +
        'import { declared, limit } from "./functions.ts"\nimport * as Live from "./live.ts"\nimport * as Other from "elsewhere"\nfunction cut(m) { return String.slice(f(), limit, m) }\nArray.append([declared, Live, Other, pipe], f())',
      errors: [{ message: calledDataLast("String.slice") }, { message: calledDataLast("Array.append") }]
    },
    // A namespace imported by name from a barrel that exports it with
    // `export * as`, of this repo's files or of a workspace package.
    ...Array.map(
      [
        ["Functions", "./index.ts"],
        ["Template", "effect-comfy/workflow"]
      ] as const,
      ([name, from]) => ({
        filename: fixture,
        code: `${strings}import { ${name} } from "${from}"\nArray.append(f())([${name}])`,
        output: `${strings}import { ${name} } from "${from}"\nArray.append([${name}], f())`,
        errors: [{ message: calledDataLast("Array.append") }]
      })
    ),
    // A member on one side, and a stable other side.
    {
      code: strings + 'String.slice(0, 1)(o.text)\nString.includes(o.needle)(`a${"b"}`)',
      output: strings + 'String.slice(o.text, 0, 1)\nString.includes(`a${"b"}`, o.needle)',
      errors: [{ message: calledDataLast("String.slice") }, { message: calledDataLast("String.includes") }]
    },
    {
      code: strings + "const name = `a${1}`\nString.includes(f())(name)",
      output: strings + "const name = `a${1}`\nString.includes(name, f())",
      errors: [{ message: calledDataLast("String.includes") }]
    },
    {
      code: strings + 'const first = "a"\nArray.append(f())([first, "b"])\nRecord.get(f())({ a: first, ["b"]: 1 })',
      output: strings + 'const first = "a"\nArray.append([first, "b"], f())\nRecord.get({ a: first, ["b"]: 1 }, f())',
      errors: [{ message: calledDataLast("Array.append") }, { message: calledDataLast("Record.get") }]
    },
    {
      code: strings + "const items = []\nArray.append(f())([...items])",
      output: null,
      errors: [{ message: calledDataLast("Array.append") }]
    },
    // A tagged value declared after a type of the same name.
    {
      code: typedFirst + "Place.$match({ Done: () => 1, Queued: () => 2 })(place)",
      output: typedFirst + "Place.$match(place, { Done: () => 1, Queued: () => 2 })",
      errors: [{ message: calledDataLast("Place.$match") }],
      filename: typescript
    },
    // Type arguments of the outer call have nowhere to go.
    {
      code: strings + 'String.includes("x")<string>(s)',
      output: null,
      errors: [{ message: calledDataLast("String.includes") }],
      filename: typescript
    },
    // A comment between the two calls has nowhere to go.
    {
      code: strings + 'String.includes("x") /* in */ (s)',
      output: null,
      errors: [{ message: calledDataLast("String.includes") }]
    }
  ]
})

tester.run("record-get", plugin.rules["record-get"], {
  valid: [
    'import { Record } from "effect"\nRecord.get(specs, classType)',
    // Keys the code spells out or computes.
    'inputs["seed"] ?? 0',
    "row[0]?.name",
    "row[i - 1] ?? 0",
    "row[row.length] ?? 0",
    "row[-1] ?? 0",
    "inputs[`seed`] ?? 0",
    'texts["prompt"] ??= text',
    "row[0] || fallback",
    "row?.[0] ?? fallback",
    { filename: typescript, code: "(row[0] as number | undefined) ?? 0" },
    // A lookup with no fallback or optional step is left to other checks.
    "const value = inputs[name]",
    "specs[name].outputNode",
    "counts[key] = 1",
    "counts[key] && count(key)",
    "override ?? counts[key]"
  ],
  invalid: [
    { code: "specs[apiNode.class_type]?.outputNode", errors: [{ message: /Record\.get/ }] },
    { code: "workflow[node] ?? {}", errors: [{ message: /Object\.prototype/ }] },
    { code: "handlers[tag]?.(payload)", errors: [{ message: /Record\.get/ }] },
    { code: "texts[`${prefix}.text`] ?? ''", errors: [{ message: /Record\.get/ }] },
    { code: "index[name]?.[0]", errors: [{ message: /Record\.get/ }] },
    // A prototype's function is truthy, so `||` keeps it too.
    { code: "counts[key] || 0", errors: [{ message: /Record\.get/ }] },
    // Chained fallbacks group left-associatively: `override ?? counts[key] ?? 0` is `(override ?? counts[key]) ?? 0`.
    { code: "override ?? counts[key] ?? 0", errors: [{ message: /Record\.get/ }] },
    { code: "a || counts[key] || b", errors: [{ message: /Record\.get/ }] },
    {
      code: "first[k] ?? second[k] ?? 0",
      errors: [{ message: /Record\.get/ }, { message: /Record\.get/ }]
    },
    {
      code: "first[k] ?? second[k] ?? third[k] ?? 0",
      errors: [{ message: /Record\.get/ }, { message: /Record\.get/ }, { message: /Record\.get/ }]
    },
    { code: "(a ?? (b ?? counts[key])) ?? 0", errors: [{ message: /Record\.get/ }] },
    { code: "(a ?? counts[key])?.toFixed()", errors: [{ message: /Record\.get/ }] },
    // An optional step before the key, or a cast or an assertion around the lookup, hides nothing.
    { code: "counts?.[key] ?? 0", errors: [{ message: /Record\.get/ }] },
    { code: "counts?.[key] || 0", errors: [{ message: /Record\.get/ }] },
    { filename: typescript, code: "(counts[key] as number | undefined) ?? 0", errors: [{ message: /Record\.get/ }] },
    { filename: typescript, code: "(counts[key] satisfies unknown) ?? 0", errors: [{ message: /Record\.get/ }] },
    { filename: typescript, code: "counts[key]! ?? 0", errors: [{ message: /Record\.get/ }] },
    { filename: typescript, code: "(<number | undefined>counts[key]) ?? 0", errors: [{ message: /Record\.get/ }] },
    {
      filename: typescript,
      code: "(counts?.[key] as number | undefined)?.toFixed()",
      errors: [{ message: /Record\.get/ }]
    },
    {
      filename: typescript,
      code: "(handlers[tag] as Handler | undefined)?.(payload)",
      errors: [{ message: /Record\.get/ }]
    },
    // `??=` and `||=` keep a prototype's function, and set nothing.
    { code: "texts[keyword] ??= text", errors: [{ message: /Record\.has before writing it.*\?\?=/ }] },
    { code: "seen[name] ||= true", errors: [{ message: /Record\.has before writing it.*\|\|=/ }] },
    { filename: typescript, code: "seen[name]! ||= true", errors: [{ message: /Record\.has/ }] }
  ]
})

const http = 'import { Effect } from "effect"\nimport { HttpServerRequest, UrlParams } from "effect/http"\n'

tester.run("search-params", plugin.rules["search-params"], {
  valid: [
    http +
      'Effect.map(HttpServerRequest.HttpServerRequest, (request) => Option.flatMap(HttpServerRequest.toURL(request), (url) => UrlParams.getFirst(UrlParams.fromInput(url.searchParams), "max_items")))',
    // A schema that expects a string fails on a repeated parameter, rather than reading it as absent.
    http + "HttpServerRequest.schemaSearchParams(schema)",
    // Not Effect's.
    "const HttpServerRequest = { ParsedSearchParams: {} }\nHttpServerRequest.ParsedSearchParams",
    'import { ParsedSearchParams } from "./mine.ts"\nParsedSearchParams',
    "params.ParsedSearchParams"
  ],
  invalid: [
    {
      code: http + "Effect.map(HttpServerRequest.ParsedSearchParams, (params) => params.max_items)",
      errors: [{ message: /UrlParams\.getFirst.*ParsedSearchParams/ }]
    },
    {
      code: 'import { HttpServerRequest as Request } from "effect/http"\nRequest.ParsedSearchParams',
      errors: [{ message: /ParsedSearchParams/ }]
    },
    {
      code: 'import * as HttpServerRequest from "effect/http/HttpServerRequest"\nHttpServerRequest.searchParamsFromURL(url)',
      errors: [{ message: /searchParamsFromURL/ }]
    },
    {
      code: 'import { ParsedSearchParams, toURL } from "effect/http/HttpServerRequest"',
      errors: [{ message: /ParsedSearchParams/ }]
    },
    {
      code: 'import * as Http from "effect/http"\nHttp.HttpServerRequest.ParsedSearchParams',
      errors: [{ message: /ParsedSearchParams/ }]
    }
  ]
})

tester.run("no-invisible-characters", plugin.rules["no-invisible-characters"], {
  valid: [
    // Escapes are visible.
    "const joiners = /[\\u200C\\u200D]/u",
    'const mark = "\\uFEFF"',
    // Visible non-ASCII text is fine.
    'const name = "Café ☕"',
    // The code generator escapes what this rule reports.
    generated,
    // Core no-irregular-whitespace reports these outside strings, templates and regexes.
    "const a = 1\u200B",
    "// a\u180Eb\nconst a = 1",
    "const a = 1 // \uFEFF",
    "\uFEFFconst a = 1"
  ],
  invalid: [
    {
      code: "const joiners = /[\u200C\u200D]/u",
      errors: [{ message: /U\+200C as \\u200C/ }, { message: /U\+200D as \\u200D/ }]
    },
    {
      code: 'const name = "a\u200Bb"',
      errors: [{ message: /U\+200B/ }]
    },
    {
      // A direction override can make code read differently from how it runs.
      code: "// \u202Eexample\nconst a = 1",
      errors: [{ message: /U\+202E/ }]
    },
    {
      code: 'const a = "\u2066b\u2069"',
      errors: [{ message: /U\+2066/ }, { message: /U\+2069/ }]
    },
    {
      code: 'const a = "x\uFEFF"',
      errors: [{ message: /U\+FEFF/ }]
    },
    {
      code: 'const a = "\u200E\u2060"',
      errors: [{ message: /U\+200E/ }, { message: /U\+2060/ }]
    },
    {
      // The Arabic letter mark changes direction like U+200F.
      code: 'const a = "x\u061Cy"',
      errors: [{ message: /U\+061C as \\u061C/ }]
    },
    {
      // A Hangul filler is a letter that shows as a blank, so it can be a name nobody sees.
      code: "const \u3164 = 1",
      errors: [{ message: /U\+3164/, line: 1, column: 6, endColumn: 7 }]
    },
    {
      // An emoji's variation selector is written as an escape too.
      code: 'const cup = "☕\uFE0F"',
      errors: [{ message: /U\+FE0F/ }]
    },
    {
      // A tag character is two UTF-16 units; the report covers both.
      code: 'const a = "x\u{E0041}y"',
      errors: [{ message: /U\+E0041 as \\u\{E0041\}/, line: 1, column: 12, endColumn: 14 }]
    },
    {
      // In a template or a regex, which the core rule skips, U+200B is reported here.
      code: "const a = `x\u200B`\nconst b = /x\u200B/u",
      errors: [
        { message: /U\+200B/, line: 1 },
        { message: /U\+200B/, line: 2 }
      ]
    }
  ]
})

tester.run("well-formed", plugin.rules["well-formed"], {
  valid: [
    'import { String } from "effect"\nString.isWellFormed(text)',
    "const letters = /\\p{Letter}/u",
    // An escaped backslash followed by text, not a property.
    "const text = /\\\\p{Surrogate}/",
    // A string that is not a RegExp's pattern.
    'const doc = "\\\\p{Surrogate}"'
  ],
  invalid: [
    { code: "const lone = /\\p{Surrogate}/u", errors: [{ message: /String\.isWellFormed/ }] },
    { code: "const lone = /\\P{Cs}/u", errors: [{ message: /String\.toWellFormed/ }] },
    { code: "const lone = /[\\p{gc=Cs}]/gu", errors: [{ message: /String\.isWellFormed/ }] },
    { code: "const lone = /\\p{General_Category=Surrogate}/v", errors: [{ message: /String\.isWellFormed/ }] },
    { code: "const lone = /\\\\\\p{Cs}/u", errors: [{ message: /String\.isWellFormed/ }] },
    { code: 'const lone = new RegExp("\\\\p{Surrogate}", "u")', errors: [{ message: /String\.isWellFormed/ }] },
    { code: "const lone = RegExp(`\\\\p{General_Category=Cs}`, 'gu')", errors: [{ message: /String\.isWellFormed/ }] }
  ]
})

const results = 'import { Array, Option, Record, Result, Stream } from "effect"\n'

tester.run("no-throwaway-result", plugin.rules["no-throwaway-result"], {
  valid: [
    results + "Array.getSomes(Array.map(ids, (id) => Record.get(nodes, id)))",
    // The failure is read.
    results + "Array.partition(ids, (id) => Result.fromOption(Record.get(nodes, id), () => id))",
    results + "const found = Result.fromOption(Record.get(nodes, id), () => undefined)",
    // The callback chooses between results.
    results + "Array.filterMap(xs, (x) => (x.on ? Result.fromOption(x.name, () => undefined) : Result.failVoid))",
    results + "Array.filterMap(xs, (x) => Result.map(Result.fromOption(x.name, () => undefined), (name) => [name]))",
    // Streams have no `getSomes`.
    results + "Stream.filterMap(events, (event) => Result.fromOption(event.id, () => undefined))",
    // Not Effect's.
    "const Result = { fromOption: (a) => a }\nxs.filterMap((x) => Result.fromOption(x, () => undefined))",
    'import { Array } from "effect"\nimport { Result } from "./mine.ts"\nArray.filterMap(xs, (x) => Result.fromOption(x, () => undefined))'
  ],
  invalid: [
    {
      code: results + "Array.filterMap(ids, (id) => Result.fromOption(Record.get(nodes, id), () => undefined))",
      output: results + "Array.getSomes(Array.map(ids, (id) => Record.get(nodes, id)))",
      errors: [{ message: /Array\.getSomes\(Array\.map\(.*Array\.filterMap drops/ }]
    },
    {
      code: results + "Record.filterMap(nodes, (node, id) => Result.fromOption(titleOf(node, id), () => undefined))",
      output: results + "Record.getSomes(Record.map(nodes, (node, id) => titleOf(node, id)))",
      errors: [{ message: /Record\.getSomes\(Record\.map\(.*Record\.filterMap drops/ }]
    },
    // Whatever the failure, `filterMap` drops it.
    {
      code: results + 'Array.filterMap(xs, (x, i) => Result.fromOption(x, () => "missing"))',
      output: results + "Array.getSomes(Array.map(xs, (x, i) => x))",
      errors: [{ message: /Array\.getSomes/ }]
    },
    {
      code: 'import * as Arr from "effect/Array"\nimport { fromOption } from "effect/Result"\nArr.filterMap(xs, (x) => fromOption(x, () => null))',
      output:
        'import * as Arr from "effect/Array"\nimport { fromOption } from "effect/Result"\nArr.getSomes(Arr.map(xs, (x) => x))',
      errors: [{ message: /Array\.getSomes/ }]
    },
    // The option keeps its own parentheses and comments.
    {
      code: results + "Array.filterMap(xs, (x) => Result.fromOption((log(x), x.name), () => undefined))",
      output: results + "Array.getSomes(Array.map(xs, (x) => (log(x), x.name)))",
      errors: [{ message: /Array\.getSomes/ }]
    },
    {
      code: results + "Array.filterMap(xs, (x) => Result.fromOption(\n// why\nx.name, // how\n() => undefined))",
      errors: [{ message: /Array\.getSomes/ }]
    },
    {
      code: results + "Array.filterMap(xs, (x) => Result.fromOption(\n// why\nx.name // how\n, () => undefined))",
      output: results + "Array.getSomes(Array.map(xs, (x) => \n// why\nx.name // how\n))",
      errors: [{ message: /Array\.getSomes/ }]
    },
    // Reported, and left to whoever wrote it: what a fix would lose or change.
    ...Array.map(
      [
        "Array.filterMap(xs, (x) => Result.fromOption(x, () => count()))",
        "Array.filterMap(xs, (x) => Result.fromOption(x, () => {}))",
        "Array.filterMap(xs, (x) => Result.fromOption(x, onNone))",
        "Array.filterMap(xs, (x) => Result.fromOption(...x))",
        "Array.filterMap(xs, (x) => Result.fromOption(/* why */ x, /* none */ () => undefined))",
        "Array.filterMap(xs, (...x) => Result.fromOption(pick(x), () => undefined))",
        "Array.filterMap(xs, (x) => Result.fromOption({ ...x }, () => undefined))",
        "pipe(xs, Array.filterMap((x) => Result.fromOption(x, () => undefined)))"
      ],
      (code) => ({ code: results + code, errors: [{ message: /Array\.getSomes/ }] })
    ),
    {
      code: 'import { filterMap } from "effect/Array"\nimport { Result } from "effect"\nfilterMap(xs, (x) => Result.fromOption(x, () => undefined))',
      errors: [{ message: /Array\.getSomes/ }]
    },
    ...Array.map(
      [
        "Array.filterMap<A, B, C>(xs, (x) => Result.fromOption(x, () => undefined))",
        "Array.filterMap(xs, (x): Result.Result<string, undefined> => Result.fromOption(x, () => undefined))",
        "Array.filterMap(xs, (x) => Result.fromOption<string, undefined>(x, () => undefined))"
      ],
      (code) => ({
        filename: "typed.ts",
        code: results + code,
        languageOptions: { parserOptions: { lang: "ts" as const } },
        errors: [{ message: /Array\.getSomes/ }]
      })
    )
  ]
})

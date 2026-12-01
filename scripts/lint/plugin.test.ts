import { Array } from "effect"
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

// String functions that take their data last only.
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

// A file of the library's, so that its relative imports name the library's files.
const librarySource = `${import.meta.dirname}/../../packages/effect-comfy/src/Probe.ts`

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
    'import { Array } from "effect"\nconst Shape = { guards: { Circle: (u) => true } }\nArray.filter([], Shape.guards.Circle)'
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
    // Exported from one of the library's files, read through a namespace of a package's entry point.
    {
      code: 'import { Array } from "effect"\nimport { ComfySchema } from "effect-comfy"\nArray.filter([], ComfySchema.RunEvent.guards.Preview)\nArray.map([], ComfySchema.TemplateSource.cases.Inline.make)',
      errors: [
        { message: /ComfySchema\.RunEvent\.guards\.Preview point-free/ },
        { message: /ComfySchema\.TemplateSource\.cases\.Inline\.make point-free/ }
      ]
    },
    // Or imported from the file by name.
    {
      filename: librarySource,
      code: 'import { Array } from "effect"\nimport { RunEvent } from "./ComfySchema.ts"\nimport { Reaction } from "./internal/follow.ts"\nArray.filter([], RunEvent.guards.Preview)\nArray.map([], Reaction.Skip)',
      errors: [{ message: /RunEvent\.guards\.Preview point-free/ }, { message: /Reaction\.Skip point-free/ }]
    },
    // Or read through a namespace that a barrel, imported by its path, exports.
    {
      filename: librarySource,
      code: 'import { Array, Effect } from "effect"\nimport { ComfySchema } from "./index.ts"\nArray.filter([], ComfySchema.RunEvent.guards.Preview)\nEffect.flatMap(Effect.void, ComfySchema.outputsOf)',
      errors: [
        { message: /ComfySchema\.RunEvent\.guards\.Preview point-free/ },
        { message: /ComfySchema\.outputsOf point-free/ }
      ]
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
      code: 'import { Array, String } from "effect"\nArray.map(["a"], String.replace("a", "b"))',
      errors: [{ message: /such as \(x\) => String\.replace\(\.\.\.\)\(x\)/ }]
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
      // A namespace of a workspace package, through its barrel.
      code:
        imports +
        'import { PngMetadata } from "effect-comfy/workflow"\nEffect.flatMap(Effect.succeed(new Uint8Array()), PngMetadata.workflow)',
      errors: [{ message: /PngMetadata\.workflow point-free/ }]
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
    // A lookup with no fallback or optional step is left to other checks.
    "const value = inputs[name]",
    "specs[name].outputNode"
  ],
  invalid: [
    { code: "specs[apiNode.class_type]?.outputNode", errors: [{ message: /Record\.get/ }] },
    { code: "workflow[node] ?? {}", errors: [{ message: /Object\.prototype/ }] },
    { code: "handlers[tag]?.(payload)", errors: [{ message: /Record\.get/ }] },
    { code: "texts[`${prefix}.text`] ?? ''", errors: [{ message: /Record\.get/ }] },
    { code: "index[name]?.[0]", errors: [{ message: /Record\.get/ }] }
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

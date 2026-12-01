import { RuleTester } from "oxlint/plugins-dev"
import { describe, it } from "vitest"
import plugin from "./plugin.ts"

RuleTester.describe = describe
RuleTester.it = it

const tester = new RuleTester({ languageOptions: { sourceType: "module" } })

const imports = `import { Array, Effect, Match, Option, Predicate, pipe } from "effect"\n`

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
    imports + 'import { ComfySchema } from "effect-comfy"\nEffect.map(Effect.succeed("1"), ComfySchema.PromptId)'
  ],
  invalid: [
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

tester.run("no-invisible-characters", plugin.rules["no-invisible-characters"], {
  valid: [
    // Escapes are visible.
    "const joiners = /[\\u200C\\u200D]/u",
    'const mark = "\\uFEFF"',
    // A byte order mark that starts the file is its encoding, not text.
    "\uFEFFconst a = 1",
    // Visible non-ASCII text is fine.
    'const name = "Café ☕"',
    // Core no-irregular-whitespace reports these outside strings, templates and regexes.
    "const a = 1\u200B",
    "// a\u180Eb\nconst a = 1",
    "const a = 1 // \uFEFF"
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

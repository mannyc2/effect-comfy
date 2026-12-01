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
    }
  ]
})

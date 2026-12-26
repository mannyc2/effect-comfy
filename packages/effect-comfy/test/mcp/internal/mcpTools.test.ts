/** The names of tools and of their inputs, and the headers a call forwards. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, HashSet, Option, Record, Schema, String } from "effect"
import { Tool } from "effect/ai"
import { HttpServerRequest } from "effect/http"
import {
  callHeaders,
  inputNames,
  parametersOf,
  toolName,
  toolNameProblems
} from "../../../src/mcp/internal/mcpTools.ts"

const long = (length: number) => String.repeat("x", length)

describe("the name of a tool", () => {
  it.each<readonly [name: string, tool: string]>([
    ["Run-Template_2", "Run-Template_2"],
    ["models.list", "models_list"],
    ["a: b", "a__b"],
    ["café", "caf_"],
    // An emoji is two UTF-16 code units but one character.
    ["a\u{1F600}b", "a_b"]
  ])("of %s is %s", (name, tool) => {
    assert.strictEqual(toolName(name), tool)
  })

  it.each<readonly [what: string, names: ReadonlyArray<string>, problems: ReadonlyArray<string>]>([
    ["at its longest", [long(64)], []],
    ["too long", [long(65)], [`tool name "${long(65)}" is longer than 64 characters`]],
    ["another's", ["a.b", "a_b"], ['"a.b" and "a_b" would both be the tool a_b']],
    // Two empty names are two problems, not also a clash.
    ["empty", ["", "a", ""], ["name 0 is empty", "name 2 is empty"]]
  ])("that is %s", (_what, names, problems) => {
    const named = Array.map(names, (name, index) => ({ name, ifEmpty: `name ${index} is empty` }))
    assert.deepStrictEqual(toolNameProblems(named), problems)
  })
})

describe("the name of an input", () => {
  it.each<readonly [what: string, names: ReadonlyArray<string>, given: ReadonlyArray<string>]>([
    [
      "stays when Claude takes it",
      ["prompt", "3.cfg", "how-many_2", long(64)],
      ["prompt", "3.cfg", "how-many_2", long(64)]
    ],
    [
      "has one _ for each run of other characters",
      ["Load Checkpoint.ckpt_name", "10:3.steps", "Prompt (positive).text", "\u6BCD.text"],
      ["Load_Checkpoint.ckpt_name", "10_3.steps", "Prompt_positive_.text", "_.text"]
    ],
    ["keeps its end when it is too long", [`${long(70)}.steps`], [`${long(58)}.steps`]],
    ["gets a number when it is taken", ["a b", "a_b", "a:b", "a_b_2"], ["a_b_3", "a_b", "a_b_4", "a_b_2"]],
    ["has room for its number", [long(65), long(66)], [long(64), `${long(62)}_2`]],
    ["is a number when it was empty", ["", "\u6BCD", "\u7236"], ["_2", "_", "__2"]]
  ])("%s", (_what, names, given) => {
    assert.deepStrictEqual(inputNames(names), Record.fromEntries(Array.zip(names, given)))
  })

  it.prop(
    "is one Claude takes, and no other input's, whatever the names are",
    { names: Schema.UniqueArray(Schema.String) },
    ({ names }) => {
      const given = Record.values(inputNames(names))
      assert.strictEqual(HashSet.size(HashSet.fromIterable(given)), names.length)
      assert.isTrue(Array.every(given, (name) => /^[a-zA-Z0-9_.-]{1,64}$/.test(name)))
    }
  )
})

describe("the parameters of a tool", () => {
  // MCP requires an object, which a struct without fields is not in JSON Schema.
  it.each<readonly [what: string, fields: Schema.Struct.Fields]>([
    ["nothing", {}],
    ["an input", { prompt: Schema.String }]
  ])("are an object for one that takes %s", (_what, fields) => {
    const tool = Tool.make("tool", { parameters: parametersOf(fields) })
    assert.strictEqual(Tool.getJsonSchema(tool).type, "object")
  })
})

class Account extends Context.Service<Account, string>()("effect-comfy/test/Account") {}

/** What a call has from an MCP request over HTTP with these headers. */
const over = (headers: Record<string, string>) =>
  Context.make(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(new Request("http://localhost/mcp", { headers }))
  )

describe("the headers of a call", () => {
  const authorization = "Bearer s3cret"

  it.effect.each<readonly [what: string, call: Context.Context<never>, sent: Readonly<Record<string, string>>]>([
    ["the authorization of its request", over({ authorization, cookie: "session=1" }), { authorization }],
    ["none without one", over({ cookie: "session=1" }), {}],
    ["none when it did not come over HTTP", Context.empty(), {}]
  ])("are %s", ([_what, call, sent]) =>
    Effect.gen(function* () {
      const headers = yield* callHeaders(undefined)
      assert.deepStrictEqual(yield* Effect.provideContext(headers, call), sent)
    })
  )

  it.effect("are the server's own, made with its services and those of the call, the call's first", () =>
    Effect.gen(function* () {
      const own = Effect.gen(function* () {
        const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest)
        return {
          account: yield* Account,
          path: Option.match(request, { onNone: () => "none", onSome: ({ url }) => url })
        }
      })
      const headers = yield* Effect.provideService(callHeaders(own), Account, "the server's")
      assert.deepStrictEqual(yield* headers, { account: "the server's", path: "none" })
      assert.deepStrictEqual(yield* Effect.provideContext(headers, Context.add(over({}), Account, "the call's")), {
        account: "the call's",
        path: "/mcp"
      })
    })
  )
})

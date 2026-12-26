/** What the headers of a pooled call come to, as `PoolRouting.Routing` hands them to the call. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Layer, Option, Schema, String } from "effect"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { gpu0 } from "../pools.ts"

type Sent = Readonly<Record<string, string>>

const { affinityHeader, backendHeader, tagsHeader } = PoolRouting
const pinnedHeader = "x-pinned"

// Two UTF-16 code units, so a cut at a length can fall between them.
const rocket = "\u{1F680}"

const Told = Schema.Struct({
  backendId: Schema.Option(PoolSchema.BackendId),
  tags: Schema.Array(Schema.String),
  affinityKey: Schema.Option(Schema.String)
})

class Calls extends RpcGroup.make(Rpc.make("Told", { success: Told })).middleware(PoolRouting.Routing) {}

// What a call with these headers is told of its routing, in a pool of `gpu-0` alone.
const told = (headers: Sent, options?: { readonly pinnedHeader: string }) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      Layer.merge(
        Calls.toLayer({ Told: () => PoolRouting.RoutingContext }),
        PoolRouting.layerRouting({ hasBackend: (id) => Effect.succeed(id === gpu0), ...options })
      )
    )
    const calls = yield* Effect.provideContext(RpcTest.makeClient(Calls), services)
    return yield* calls.Told(undefined, { headers })
  })

const nothing = { backendId: Option.none(), tags: [], affinityKey: Option.none() }

describe("a pooled call", () => {
  it.effect.each<readonly [what: string, headers: Sent, routing: Partial<typeof Told.Type>]>([
    ["no headers", {}, {}],
    ["a backend", { [backendHeader]: "gpu-0" }, { backendId: Option.some(gpu0) }],
    ["tags, once each", { [tagsHeader]: " flux , 80gb,flux ,, " }, { tags: ["flux", "80gb"] }],
    ["empty tags", { [tagsHeader]: " , " }, {}],
    [
      "more tags than a call may have",
      {
        [tagsHeader]: Array.join(
          Array.makeBy(40, (at) => `t${at}`),
          ","
        )
      },
      { tags: Array.makeBy(32, (at) => `t${at}`) }
    ],
    [
      "tags too long, which are cut",
      { [tagsHeader]: `${String.repeat("z", 80)},${String.repeat("a", 63)}${rocket}` },
      { tags: [String.repeat("z", 64), `${String.repeat("a", 63)}\u{FFFD}`] }
    ],
    ["an affinity key", { [affinityHeader]: " flux-dev " }, { affinityKey: Option.some("flux-dev") }],
    ["a blank affinity key", { [affinityHeader]: "  " }, {}],
    [
      "an affinity key too long, which is cut",
      { [affinityHeader]: `${String.repeat("m", 255)}${rocket}` },
      { affinityKey: Option.some(`${String.repeat("m", 255)}\u{FFFD}`) }
    ]
  ])("with %s", ([, headers, routing]) =>
    Effect.map(told(headers), (context) => assert.deepStrictEqual(context, { ...nothing, ...routing }))
  )

  it.effect.each<readonly [what: string, sent: string, named: string]>([
    ["that is not there", "gpu-99", "gpu-99"],
    ["of no name", "", ""],
    ["of a name no backend can have", "../GPU", "../GPU"],
    ["of a long name, whose start is given back", String.repeat("x", 500), String.repeat("x", 128)],
    [
      "of a long name that is cut in a character",
      `${String.repeat("a", 127)}${rocket}`,
      `${String.repeat("a", 127)}\u{FFFD}`
    ]
  ])("for a backend %s fails", ([, sent, named]) =>
    Effect.map(Effect.flip(told({ [backendHeader]: sent })), (error) =>
      assert.deepStrictEqual(error, new PoolError.UnknownBackend({ backendId: named }))
    )
  )

  it.effect("at the address of one backend goes there, whatever its other headers say", () =>
    Effect.gen(function* () {
      const others = { [backendHeader]: "gpu-99", [tagsHeader]: "flux", [affinityHeader]: "flux-dev" }
      const pinned = (headers: Sent) => told({ ...headers, ...others }, { pinnedHeader })
      assert.deepStrictEqual(yield* pinned({ [pinnedHeader]: "gpu-0" }), { ...nothing, backendId: Option.some(gpu0) })
      for (const [headers, backendId] of [
        [{ [pinnedHeader]: "gpu-1" }, "gpu-1"],
        [{}, ""]
      ] as const) {
        assert.deepStrictEqual(yield* Effect.flip(pinned(headers)), new PoolError.UnknownBackend({ backendId }))
      }
    })
  )
})

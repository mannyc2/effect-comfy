import { assert, layer } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Redacted } from "effect"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { RpcGuards } from "../src/index.ts"
import { authorization, Env, guardedClient } from "./ComfyRpcEnv.ts"

layer(Env, { buildPerTest: true })("RpcGuards", (it) => {
  it.effect("the in-process client runs the bearer token check", () =>
    Effect.gen(function* () {
      const comfy = yield* guardedClient
      const denied = yield* comfy("GetSystemStats", undefined).pipe(Effect.flip)
      assert.instanceOf(denied, RpcGuards.Unauthorized)
      const wrong = yield* comfy("GetSystemStats", undefined, { headers: { authorization: "Bearer nope" } }).pipe(
        Effect.flip
      )
      assert.instanceOf(wrong, RpcGuards.Unauthorized)
      const stats = yield* comfy("GetSystemStats", undefined, { headers: authorization })
      assert.strictEqual(stats.system.os, "posix")
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("RpcGuards.layerBearerToken", (it) => {
  // A call's own headers are not trimmed as HTTP trims a header line, so
  // `authorization: "Bearer "` would match an empty token.
  it.effect("refuses a token that is empty or only whitespace, which any caller could send", () =>
    Effect.gen(function* () {
      for (const token of ["", " \t"]) {
        const exit = yield* Effect.exit(Layer.build(RpcGuards.layerBearerToken(Redacted.make(token))))
        assert.isTrue(
          Exit.isFailure(exit) && Cause.isIllegalArgumentError(Cause.squash(exit.cause)),
          `the token "${token}" was taken`
        )
      }
    }).pipe(Effect.scoped)
  )
})

// A procedure that dies with a message that must not reach the caller.
class BoomRpcs extends RpcGroup.make(Rpc.make("Boom"), Rpc.make("BoomWhileInterrupted")).middleware(
  RpcGuards.HideDefects
) {}

const secret = new Error("could not read /home/tim/secrets.json")

const BoomHandlers = BoomRpcs.toLayer({
  Boom: () => Effect.die(secret),
  BoomWhileInterrupted: () => Effect.failCause(Cause.combine(Cause.die(secret), Cause.interrupt()))
})

layer(Layer.merge(BoomHandlers, RpcGuards.layerHideDefects))("RpcGuards.HideDefects", (it) => {
  it.effect("sends the caller a defect without its message", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("Boom", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.strictEqual(Cause.squash(exit.cause), "Internal error")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("hides a defect that came with an interruption", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("BoomWhileInterrupted", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.notInclude(Cause.pretty(exit.cause), "secrets.json")
      }
    }).pipe(Effect.scoped)
  )
})

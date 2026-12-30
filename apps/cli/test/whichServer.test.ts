/**
 * Which ComfyUI a command reaches: the one on this computer, or one behind the
 * host at `COMFY_HOST_URL`. A command that is meant for another must not do its
 * work here.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect } from "effect"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { MissingHostUrl } from "../src/internal/config.ts"
import { comfy, folderOf, layerWith, refused, serve, until } from "./comfy.ts"

// What the ComfyUI here was asked to do with its queue.
const queueCalls = Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted("/queue"))

layer(layerWith({}), { buildPerTest: true })("Without COMFY_HOST_URL", (it) => {
  it.effect.each<readonly [args: ReadonlyArray<string>, variables: Readonly<Record<string, string>>, named: string]>([
    [["clear-queue", "--yes", "--backend", "gpu-2"], {}, "--backend"],
    [["clear-queue", "--yes", "--tags", "a100"], {}, "--tags"],
    [["clear-queue", "--yes", "--affinity", "flux"], {}, "--affinity"],
    [["clear-queue", "--yes"], { COMFY_BACKEND: "gpu-2" }, "COMFY_BACKEND"],
    [["backends", "list-backends"], {}, "comfy backends"]
  ])("%j with %j is refused rather than sent to the ComfyUI here", ([args, variables, named]) =>
    Effect.gen(function* () {
      const { error } = yield* refused(args, variables)
      assert.instanceOf(error, MissingHostUrl)
      assert.include(error.needed, named)
      assert.deepStrictEqual(yield* queueCalls, [])
    })
  )

  it.effect("COMFY_BACKEND is no matter to a command that asks no ComfyUI", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "workflow.json": Samples.txt2imgEditor, "nodes.json": Samples.objectInfo })
      const args = ["convert", at("workflow.json"), "--object-info", at("nodes.json")]
      assert.include(Array.join((yield* comfy(args, { COMFY_BACKEND: "gpu-2" })).out, "\n"), "KSampler")
    })
  )

  it.effect("a command that names no backend works on the ComfyUI here", () =>
    Effect.gen(function* () {
      yield* comfy(["clear-queue", "--yes"])
      assert.lengthOf(yield* queueCalls, 1)
    })
  )
})

layer(layerWith({}), { buildPerTest: true })("At a comfy serve of one ComfyUI", (it) => {
  it.effect.each<readonly [args: ReadonlyArray<string>, says: string]>([
    [
      ["clear-queue", "--yes", "--backend", "gpu-2"],
      'Unknown ComfyUI backend \\"gpu-2\\": this host serves a single ComfyUI'
    ],
    [
      ["clear-queue", "--yes", "--tags", "a100"],
      'No ComfyUI backend has the tags \\"a100\\": this host serves a single ComfyUI'
    ],
    [["backends", "list-backends"], "The ComfyUI host has no cluster procedures: it serves a single ComfyUI"]
  ])("%j fails, and says that there is one", ([args, says]) =>
    Effect.gen(function* () {
      const { err, error } = yield* refused(args, (yield* serve([])).caller)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.include(Array.join(err, "\n"), says)
      assert.deepStrictEqual(yield* queueCalls, [])
    })
  )

  it.effect("COMFY_HOST_ADMIN_TOKEN, given to both, keeps ComfyUI's log to the admin", () =>
    Effect.gen(function* () {
      const admin = { COMFY_HOST_ADMIN_TOKEN: "admin" }
      const { caller } = yield* serve([], admin)
      const follow = ["subscribe-logs", "--backlog"]
      const { log } = yield* FakeComfy.Fake
      yield* log("held\n")
      const { err, error } = yield* refused(follow, caller)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.include(Array.join(err, "\n"), "COMFY_HOST_ADMIN_TOKEN")
      yield* until("held", follow, { ...caller, ...admin })
    })
  )
})

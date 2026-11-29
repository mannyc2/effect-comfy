import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { CliError, Command } from "effect/cli"
import { TestConsole } from "effect/testing"
import { ComfyClient } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { studio } from "../src/09-your-own-cli.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"
import { lastQueuedInputs, queuedWorkflows } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfyLive),
  Layer.provideMerge(NodeServices.layer)
)

const run = (...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* Command.runWith(yield* studio, { version: "1.0.0" })(args)
  })

// Enough of `get-system-stats`' JSON to check it.
const SystemStatsLine = Schema.fromJsonString(Schema.Struct({ system: Schema.Struct({ os: Schema.String }) }))

layer(Env, { buildPerTest: true })("09-your-own-cli", (it) => {
  it.effect("prints a derived command's result as JSON", () =>
    Effect.gen(function* () {
      yield* run("get-system-stats")
      const [line] = yield* TestConsole.logLines
      const stats = yield* Schema.decodeUnknownEffect(SystemStatsLine)(line)
      assert.strictEqual(stats.system.os, FakeComfy.systemStats.system.os)
    })
  )

  it.effect("runs a destructive procedure only with --yes", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(run("clear-queue"))
      assert.instanceOf(refused, RpcCli.ConfirmationRequired)
      yield* run("clear-queue", "--yes")
    })
  )

  it.effect("paints with the prompt and the values set", () =>
    Effect.gen(function* () {
      yield* run("paint", "a fox at night", "--set", "KSampler.steps=30")
      assert.strictEqual((yield* lastQueuedInputs("6"))["text"], "a fox at night")
      assert.strictEqual((yield* lastQueuedInputs("3"))["steps"], 30)
      assert.include(yield* TestConsole.logLines, "Done: 1 image(s) in ComfyUI's output folder")
    })
  )

  it.effect("refuses a workflow path outside ComfyUI's workflows folder", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(run("paint", "a fox", "--workflow", "../secrets.json"))
      // The CLI prints the path's problem with the command's help.
      assert.instanceOf(error, CliError.ShowHelp)
      assert.deepStrictEqual(yield* queuedWorkflows, [])
    })
  )
})

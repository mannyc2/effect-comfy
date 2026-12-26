import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Fiber, FileSystem, Layer, Stream, String } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { PoolRouting } from "effect-comfy/pool"
import { awaitRpcUrl, BaseEnv, configured, makeFakeBackend, stderrLines, withConfig } from "./serving.ts"

const token = "directory-tok"

const promptId = ComfySchema.PromptId.make("5d0b2c6e-7f41-4a39-9c1e-2b8f6d3a7e10")

const workflow = {
  "1": { class_type: "SaveImage", inputs: { images: ["0", 0] } },
  "0": { class_type: "KSampler", inputs: {} }
}

/** Two ComfyUIs, and a folder for what `comfy serve` keeps. */
const twoComfyUIs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped()
  const gpus = yield* Effect.all([makeFakeBackend, makeFakeBackend])
  const backends = Array.flatMap(gpus, ({ connection }, index) => [
    "--backend",
    `gpu-${index}=${connection.baseUrl.href}`
  ])
  return {
    home,
    /** Serves both with `flags`, does `use` with a client of it, and stops. */
    serving: Effect.fnUntraced(function* <A, E>(
      flags: ReadonlyArray<string>,
      environment: Record<string, string>,
      use: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E>
    ) {
      const before = (yield* stderrLines).length
      const serve = yield* Effect.forkScoped(
        configured(["serve", ...backends, "--routing", "round-robin", ...flags]).pipe(
          withConfig({ COMFY_HOST_TOKEN: token, ...environment })
        )
      )
      const url = yield* awaitRpcUrl(before)
      const client = yield* Layer.build(
        ClusterClient.layerComfyClient({ url, headers: { authorization: `Bearer ${token}` } })
      )
      const done = yield* use(Context.get(client, ComfyClient.ComfyClient))
      yield* Fiber.interrupt(serve)
      return done
    }),
    /** How many prompts each ComfyUI was given, `gpu-0` first. */
    made: Effect.forEach(gpus, ({ fake }) => Effect.map(fake.submittedWorkflows, (workflows) => workflows.length))
  }
})

const run = (comfy: ComfyClient.ComfyClient["Service"]) => Stream.runDrain(comfy("Run", { workflow, promptId }))

layer(BaseEnv, { buildPerTest: true })("what comfy serve remembers of its prompts when it starts again", (test) => {
  test.effect.each<
    readonly [
      name: string,
      flags: (home: string) => readonly [first: ReadonlyArray<string>, second: ReadonlyArray<string>],
      made: ReadonlyArray<number>
    ]
  >([
    ["by default, on the same port", () => [[], []], [0, 1]],
    [
      "by default, on another port",
      () => [
        ["--port", "8201"],
        ["--port", "8202"]
      ],
      [1, 1]
    ],
    [
      "with auto",
      () => [
        ["--prompt-directory", "auto"],
        ["--prompt-directory", "auto"]
      ],
      [0, 1]
    ],
    [
      "with a folder, on another port",
      (home) => [
        ["--port", "8201", "--prompt-directory", `${home}/prompts`],
        ["--port", "8202", "--prompt-directory", `${home}/prompts`]
      ],
      [0, 1]
    ],
    [
      "with memory",
      () => [
        ["--prompt-directory", "memory"],
        ["--prompt-directory", "memory"]
      ],
      [1, 1]
    ]
  ])("%s", ([, flags, made]) =>
    Effect.gen(function* () {
      const comfy = yield* twoComfyUIs
      const [first, second] = flags(comfy.home)
      const environment = { XDG_STATE_HOME: comfy.home }
      yield* comfy.serving(first, environment, (client) => PoolRouting.withBackend(run(client), "gpu-1"))
      yield* comfy.serving(second, environment, (client) => run(client))
      assert.deepStrictEqual(yield* comfy.made, made)
    })
  )

  test.effect("nothing, and says so, when it has no folder of its own to keep it in", () =>
    Effect.gen(function* () {
      const comfy = yield* twoComfyUIs
      yield* comfy.serving([], {}, (client) => run(client))
      assert.isTrue(Array.some(yield* stderrLines, (line) => String.includes(line, "--prompt-directory")))
      assert.deepStrictEqual(yield* comfy.made, [1, 0])
    })
  )
})

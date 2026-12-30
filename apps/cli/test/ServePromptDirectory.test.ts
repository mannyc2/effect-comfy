import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, FileSystem, Layer, Stream, String } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { PoolRouting } from "effect-comfy/pool"
import { Unusable } from "../src/internal/unusable.ts"
import { anotherComfyUI, layerWith, printed, refused, serve } from "./comfy.ts"

const promptId = ComfySchema.PromptId.make("5d0b2c6e-7f41-4a39-9c1e-2b8f6d3a7e10")

const workflow = {
  "1": { class_type: "SaveImage", inputs: { images: ["0", 0] } },
  "0": { class_type: "KSampler", inputs: {} }
}

/** Two ComfyUIs, and a folder for what `comfy serve` keeps. */
const twoComfyUIs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped()
  const gpus = yield* Effect.all([anotherComfyUI, anotherComfyUI])
  const backends = Array.flatMap(gpus, ({ address }, index) => ["--backend", `gpu-${index}=${address.href}`])
  return {
    home,
    /** Serves both with `flags`, does `use` with a client of it, and stops. */
    serving: Effect.fnUntraced(function* <A, E>(
      flags: ReadonlyArray<string>,
      environment: Record<string, string>,
      use: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E>
    ) {
      const { stop, url } = yield* serve([...backends, "--routing", "round-robin", ...flags], environment)
      const client = yield* Layer.build(ComfyClient.layerRemote({ url, headers: { authorization: "Bearer chosen" } }))
      const done = yield* use(Context.get(client, ComfyClient.ComfyClient))
      yield* stop
      return done
    }),
    /** How many prompts each ComfyUI was given, `gpu-0` first. */
    made: Effect.forEach(gpus, ({ fake }) => Effect.map(fake.submittedWorkflows, (workflows) => workflows.length))
  }
})

const run = (comfy: ComfyClient.ComfyClient["Service"]) => Stream.runDrain(comfy("Run", { workflow, promptId }))

layer(layerWith({}), { buildPerTest: true })(
  "what comfy serve remembers of its prompts when it starts again",
  (test) => {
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
        const warning = Array.filter((yield* printed).err, (line) => String.includes(line, "--prompt-directory"))
        assert.match(Array.join(warning, "\n"), /\(--prompt-directory\)\. your state directory: HOME is not set$/)
        assert.deepStrictEqual(yield* comfy.made, [1, 0])
      })
    )

    test.effect.each<readonly [where: string, says: string]>([
      ["$home/locked/prompts", "$home/locked/prompts: Permission denied"],
      ["$home/notes.txt/prompts", "$home/notes.txt/prompts: A part of this path is a file, not a folder"],
      ["auto", "$home/locked/effect-comfy/prompt-directory/8201: Permission denied"]
    ])("nothing, when it can't make the folder %s, and says so in one line", ([where, says]) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { home } = yield* twoComfyUIs
        yield* fs.makeDirectory(`${home}/locked`, { mode: 0o555 })
        yield* fs.writeFileString(`${home}/notes.txt`, "notes")
        const { err, error } = yield* refused(
          [
            "serve",
            "--backend",
            "gpu-0=http://127.0.0.1:1",
            "--port",
            "8201",
            "--prompt-directory",
            String.replace(where, "$home", home)
          ],
          { COMFY_HOST_TOKEN: "chosen", XDG_STATE_HOME: `${home}/locked` }
        )
        assert.instanceOf(error, Unusable)
        assert.deepStrictEqual(err, [`\nERROR\n  comfy: ${String.replace(says, "$home", home)}`])
      })
    )
  }
)

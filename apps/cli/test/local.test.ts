import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { ConfigProvider, Context, Effect, FileSystem, Layer, Option, Path, PlatformError, Ref } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { ComfyClient, ComfyError } from "effect-comfy"
import { layerClient, layerClientOfRunning } from "../src/internal/client.ts"
import { comfyTarget, InvalidLocalFile } from "../src/internal/local.ts"

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

/** Writes `text` in a file of this name in a temporary folder, and gives its path. */
const fileOf = Effect.fnUntraced(function* (name: string, text: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(yield* fs.makeTempDirectoryScoped(), name)
  yield* fs.writeFileString(file, text)
  return file
})

layer(
  Layer.mergeAll(
    NodeServices.layer,
    NodeSocket.layerWebSocketConstructor,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto
  )
)("COMFY_LOCAL", (it) => {
  it.effect("is the ComfyUI to use when no address is given", () =>
    Effect.gen(function* () {
      const file = yield* fileOf("comfy.json", '{"docker": {"image": "comfyui"}, "port": 9000, "stopAfter": "1 hour"}')
      const found = yield* comfyTarget.pipe(withConfig({ COMFY_LOCAL: file }))
      assert.strictEqual(found.baseUrl.href, "http://127.0.0.1:9000/")
      assert.isTrue(Option.isSome(found.local))

      const addressed = yield* comfyTarget.pipe(withConfig({ COMFY_LOCAL: file, COMFYUI_URL: "http://gpu.lan:8188" }))
      assert.strictEqual(addressed.baseUrl.href, "http://gpu.lan:8188/")
      assert.isTrue(Option.isNone(addressed.local))

      const neither = yield* comfyTarget.pipe(withConfig({}))
      assert.strictEqual(neither.baseUrl.href, "http://127.0.0.1:8188/")
      assert.isTrue(Option.isNone(neither.local))
    }).pipe(Effect.scoped)
  )

  it.effect("is started by the commands' client, and never by the one that asks while an editor is open", () =>
    Effect.gen(function* () {
      // Nothing listens at port 1.
      const file = yield* fileOf("comfy.json", '{"docker": {"image": "comfyui"}, "port": 1}')
      const programs = yield* Ref.make<ReadonlyArray<string>>([])
      const spawner = ChildProcessSpawner.make(
        Effect.fnUntraced(function* (command) {
          const program = ChildProcess.isStandardCommand(command) ? command.command : "a pipe"
          yield* Ref.update(programs, (all) => [...all, program])
          return yield* PlatformError.systemError({ _tag: "NotFound", module: "ChildProcess", method: "spawn" })
        })
      )
      const ask = (client: typeof layerClient) =>
        Layer.build(client).pipe(
          Effect.flatMap((built) => Context.get(built, ComfyClient.ComfyClient)("GetFeatures")),
          Effect.flip,
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          withConfig({ COMFY_LOCAL: file })
        )
      assert.instanceOf(yield* ask(layerClientOfRunning), ComfyError.ComfyRequestError)
      assert.deepStrictEqual(yield* Ref.get(programs), [])
      assert.instanceOf(yield* ask(layerClient), ComfyError.ComfyRequestError)
      assert.deepStrictEqual(yield* Ref.get(programs), ["docker"])
    }).pipe(Effect.scoped)
  )

  it.effect("can be YAML or TOML too", () =>
    Effect.gen(function* () {
      for (const [name, text] of [
        ["comfy.yaml", "folder:\n  path: ./ComfyUI\nport: 9000\n"],
        ["comfy.toml", 'port = 9000\n[folder]\npath = "./ComfyUI"\n']
      ] as const) {
        const { baseUrl } = yield* comfyTarget.pipe(withConfig({ COMFY_LOCAL: yield* fileOf(name, text) }))
        assert.strictEqual(baseUrl.port, "9000")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("says what is wrong with a file that cannot be used", () =>
    Effect.gen(function* () {
      for (const [text, wrong] of [
        ["{", "Failed to parse"],
        ['{"port": 9000}', "docker"],
        ['{"docker": {"image": "comfyui"}, "stopAfter": "0 seconds"}', "must be longer than zero"],
        ['{"docker": {"image": "comfyui"}, "port": 70000}', "65535"]
      ] as const) {
        const file = yield* fileOf("comfy.json", text)
        const error = yield* Effect.flip(comfyTarget.pipe(withConfig({ COMFY_LOCAL: file })))
        assert.instanceOf(error, InvalidLocalFile)
        assert.include(error.message, file)
        assert.include(error.message, wrong)
      }
      const missing = yield* Effect.flip(comfyTarget.pipe(withConfig({ COMFY_LOCAL: "/nowhere/comfy.json" })))
      assert.include(missing.message, "/nowhere/comfy.json")
    }).pipe(Effect.scoped)
  )
})

/**
 * Records ComfyUI fixtures from a clean ComfyUI (`docs/fixtures.md`).
 *
 *   bun run fixtures:update [--assets] [--keep] [--check] [--no-build] [--ssh host] [--pages n]
 *
 * Starts `scripts/comfyui/compose.yaml` (or `compose.assets.yaml` with
 * `--assets`), on the Docker host `DOCKER_CONTEXT` names (through an SSH
 * tunnel to `--ssh` or `COMFY_FIXTURES_SSH` when given), records into
 * `packages/effect-comfy/test/fixtures/comfyui/<version>/` (or
 * `<version>-assets/`), and stops the stack. `--check` fails when the
 * recording differs from the one it replaces (in CI's fresh checkout, the
 * committed one), so a change in what ComfyUI sends cannot go unnoticed.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Context, Effect, HashMap, Layer, Logger, type Option, Path, Result, String } from "effect"
import { Command, Flag } from "effect/cli"
import { FetchHttpClient, type HttpClient } from "effect/http"
import { root } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { compare, filesIn } from "./Check.ts"
import * as DevTools from "./DevTools.ts"
import * as Editor from "./Editor.ts"
import { record } from "./Record.ts"
import { recordAssets } from "./RecordAssets.ts"
import * as Session from "./Session.ts"
import * as Stack from "./Stack.ts"

const flags = {
  assets: Flag.Boolean("assets").pipe(
    Flag.withDescription("Record ComfyUI with --enable-assets --enable-asset-hashing (without Chrome)"),
    Flag.withDefault(false)
  ),
  keep: Flag.Boolean("keep").pipe(
    Flag.withDescription("Leave the stack running afterwards, to record again sooner"),
    Flag.withDefault(false)
  ),
  check: Flag.Boolean("check").pipe(
    Flag.withDescription("Fail when the recording differs from the one it replaces"),
    Flag.withDefault(false)
  ),
  noBuild: Flag.Boolean("no-build").pipe(
    Flag.withDescription("Reuse the existing ComfyUI Docker image without rebuilding"),
    Flag.withDefault(false)
  ),
  ssh: Flag.String("ssh").pipe(
    Flag.withDescription("Reach the Docker host through an SSH tunnel to this host"),
    Flag.withFallbackConfig(Config.String("COMFY_FIXTURES_SSH")),
    Flag.optional
  ),
  comfyuiPort: Flag.Int("comfyui-port").pipe(
    Flag.withDescription("The local port the tunnel forwards to ComfyUI"),
    Flag.withDefault(Stack.composePorts.comfyui)
  ),
  devtoolsPort: Flag.Int("devtools-port").pipe(
    Flag.withDescription("The local port the tunnel forwards to Chrome's DevTools"),
    Flag.withDefault(Stack.composePorts.devtools)
  ),
  pages: Flag.Int("pages").pipe(
    Flag.withDescription("How many editors convert templates side by side"),
    Flag.withDefault(4)
  )
}

interface RecorderOptions {
  readonly assets: boolean
  readonly keep: boolean
  readonly noBuild: boolean
  readonly ssh: Option.Option<string>
  readonly comfyuiPort: number
  readonly devtoolsPort: number
  readonly pages: number
}

type RecordError = Effect.Error<ReturnType<typeof record>> | Effect.Error<ReturnType<typeof recordAssets>>

class Recorder extends Context.Service<Recorder, { readonly run: Effect.Effect<string, RecordError> }>()(
  "scripts/fixtures/Recorder"
) {}

// The stack and recording mode as the flags describe them: default starts
// ComfyUI + Chrome; `--assets` starts ComfyUI with asset flags and no Chrome.
const recorder = (options: RecorderOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const path = yield* Path.Path
      if (options.assets) {
        const StackLive = Stack.layer({
          compose: yield* path.fromFileUrl(new URL("../comfyui/compose.assets.yaml", import.meta.url)),
          keep: options.keep,
          build: !options.noBuild,
          chrome: false,
          ssh: options.ssh,
          ports: { comfyui: options.comfyuiPort, devtools: options.devtoolsPort }
        })
        const RunLive = Layer.effect(
          Recorder,
          Effect.gen(function* () {
            const context = yield* Effect.context<
              Stack.Stack | Session.Session | Path.Path | NodeServices.NodeServices | HttpClient.HttpClient
            >()
            return Recorder.of({ run: Effect.provideContext(recordAssets(), context) })
          })
        )
        return RunLive.pipe(Layer.provide(Session.layer), Layer.provide(StackLive))
      }
      const StackLive = Stack.layer({
        compose: yield* path.fromFileUrl(new URL("../comfyui/compose.yaml", import.meta.url)),
        keep: options.keep,
        build: !options.noBuild,
        ssh: options.ssh,
        ports: { comfyui: options.comfyuiPort, devtools: options.devtoolsPort }
      })
      const DevToolsLive = Layer.unwrap(Effect.map(Stack.Stack, (stack) => DevTools.layer(stack.devtools)))
      const EditorLive = Layer.unwrap(
        Effect.map(Stack.Stack, (stack) => Editor.layer(stack.comfyuiForChrome, options.pages))
      )
      const RunLive = Layer.effect(
        Recorder,
        Effect.gen(function* () {
          const context = yield* Effect.context<
            Stack.Stack | Session.Session | Editor.Editor | DevTools.DevTools | Path.Path | NodeServices.NodeServices
          >()
          return Recorder.of({ run: Effect.provideContext(record({ concurrency: options.pages }), context) })
        })
      )
      return RunLive.pipe(
        Layer.provide(Layer.mergeAll(Session.layer, Layer.provideMerge(EditorLive, DevToolsLive))),
        Layer.provide(StackLive)
      )
    })
  )

const fixtures = Command.make(
  "fixtures",
  flags,
  Effect.fnUntraced(function* ({ check }) {
    const path = yield* Path.Path
    const fixturesDir = yield* path.fromFileUrl(root)
    // Every recording as it was, since the new one replaces its version's
    // folder and the version is known only once ComfyUI answers.
    const before = check ? yield* filesIn(fixturesDir) : HashMap.empty<string, Uint8Array>()
    const dir = yield* (yield* Recorder).run
    if (check) {
      const prefix = `${path.relative(fixturesDir, dir)}${path.sep}`
      const replaced = Array.filterMap(HashMap.toEntries(before), ([name, bytes]) =>
        String.startsWith(name, prefix)
          ? Result.succeed([String.slice(name, prefix.length), bytes] as const)
          : Result.failVoid
      )
      yield* compare(dir, HashMap.fromIterable(replaced))
    }
  })
).pipe(
  Command.withDescription("Record ComfyUI fixtures from a clean ComfyUI"),
  Command.provide((options) => recorder(options))
)

const Platform = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  Layer.succeed(Logger.LogToStderr, true)
)

fixtures.pipe(Command.run({ version: "0.0.0" }), Effect.provide(Platform), NodeRuntime.runMain)

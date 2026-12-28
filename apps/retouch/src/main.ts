/**
 * Starts the app and says where it is.
 *
 *   bun run retouch                         a pretend ComfyUI, to try it on
 *   bun run retouch --workflow edit.json    your own ComfyUI, and your own workflow
 *
 * @since 0.0.0
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the composition root picks Node's HTTP server
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Config, Console, Effect, FileSystem, Layer, Option, Path, Redacted, Stdio } from "effect"
import { Command, Flag } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { Workflow } from "effect-comfy/workflow"
import { bundle } from "./server/bundle.ts"
import * as Page from "./server/Page.ts"
import * as Painter from "./server/Painter.ts"
import { type Chosen, setupOf } from "./server/Setup.ts"

const input = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.withMetavar("node.input"), Flag.optional)

const given = <Key extends string>(key: Key, value: Option.Option<string>): { readonly [K in Key]?: string } =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a computed key widens to a string index
  Option.match(value, { onNone: () => ({}), onSome: (address) => ({ [key]: address }) }) as {
    readonly [K in Key]?: string
  }

// A client and the connection the page's host uses, to one ComfyUI.
const RealComfy = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layerFromConnection.pipe(Layer.provideMerge(ComfyConnection.layer({ baseUrl })))
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

// What the page proves with that it came from this server: new each time the app starts.
const newToken = Effect.map(SecureRandom.make((size) => SecureRandom.randomBytesUnsafe(size)).uuidV4(), (id) =>
  Redacted.make(id)
)

const serve = Effect.fnUntraced(function* (
  chosen: Chosen,
  { dev, port }: { readonly dev: boolean; readonly port: number }
) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const here = yield* path.fromFileUrl(new URL(".", import.meta.url))
  const setup = yield* setupOf(chosen)
  // The page is built once, the first time it is asked for; while you work on it, every time.
  // oxlint-disable-next-line effect/noInterruptibleMemo -- a page that is closed while it is built leaves the next one to build it
  const once = <A, E>(build: Effect.Effect<A, E>) => (dev ? Effect.succeed(build) : Effect.cached(build))
  const page = Page.layer({
    script: yield* once(bundle(path.join(here, "page", "entry.ts"))),
    worker: yield* once(bundle(path.join(here, "page", "worker.ts"))),
    styles: yield* once(fs.readFileString(path.join(here, "page", "style.css"))),
    token: yield* newToken,
    setup,
    files: path.join(here, "..", "files")
  })
  yield* Console.log(`Retouch is at http://localhost:${port}`)
  return yield* Layer.launch(
    HttpRouter.serve(page, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" }))
    )
  )
})

const retouch = Command.make(
  "retouch",
  {
    workflow: Flag.File("workflow").pipe(
      Flag.withDescription(
        "The workflow to run, as ComfyUI saves or exports it. Without one, a pretend ComfyUI is used."
      ),
      Flag.optional
    ),
    port: Flag.Int("port").pipe(Flag.withDescription("Where to serve the page"), Flag.withDefault(4420)),
    dev: Flag.Boolean("dev").pipe(
      Flag.withDescription("Build the page anew each time it is opened"),
      Flag.withDefault(false)
    ),
    photo: input("photo", "The input that takes the photo"),
    mask: input("mask", "The input that takes the marked part"),
    words: input("words", "The input that takes what to change"),
    seed: input("seed", "The input that takes the seed")
  },
  Effect.fnUntraced(function* ({ dev, mask, photo, port, seed, words, workflow }) {
    const how = { dev, port }
    const inputs = {
      ...given("picture", photo),
      ...given("mask", mask),
      ...given("words", words),
      ...given("seed", seed)
    }
    if (Option.isNone(workflow)) {
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Painter.workflow })
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- which ComfyUI it is depends on the arguments
      return yield* Effect.provide(
        serve({ name: "Pretend ComfyUI", pretend: true, source, inputs }, how),
        Painter.layer
      )
    }
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const source = ComfySchema.TemplateSource.cases.Inline.make({
      workflow: yield* Workflow.fromJson(yield* fs.readFileString(workflow.value))
    })
    const name = path.basename(workflow.value, ".json")
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- which ComfyUI it is depends on the arguments
    return yield* Effect.provide(serve({ name, pretend: false, source, inputs }, how), RealComfy)
  })
).pipe(Command.withDescription("Change one part of a photo, and nothing else"))

Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  return yield* Command.runWith(retouch, { version: "0.0.0" })(args)
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

// @name postcards.ts
// @caller guides/give-an-agent-a-workflow/many starts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Array,
  Effect,
  Layer,
  Logger,
  Schema,
  Semaphore
} from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"

class NoPostcard extends Schema.TaggedError<
  NoPostcard,
  { readonly brand: unique symbol }
>()("NoPostcard", { message: Schema.String }) {}

const Postcard = Tool.make("postcard", {
  description:
    "Paints a postcard in about ten seconds, and shows it.",
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMaxLength(300)).annotate({
      description: "What is on it: a place, its light, a season"
    }),
    shape: Schema.Literals(["square", "wide"])
  }),
  success: Schema.Array(Schema.Uint8Array),
  failure: NoPostcard
})
const tools = Toolkit.make(Postcard)

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

const busy = new NoPostcard({
  message: "Gave up: ComfyUI is busy. Tell the user, don't try again."
})

const Painter = tools.toLayer(
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const easel = yield* Semaphore.make(1)
    const postcard = Effect.fn(
      function* ({ shape, text }: Tool.Parameters<typeof Postcard>) {
        const isWide = shape === "wide"
        const run = comfy("RunTemplate", {
          source,
          params: {
            "Positive.text": `${text}, gouache on rough paper`,
            "Empty Latent Image.width": isWide ? 1216 : 1024,
            "Empty Latent Image.height": isWide ? 832 : 1024
          },
          randomizeSeeds: true
        })
        const outputs = yield* ComfySchema.outputsOf(run)
        return yield* Effect.forEach(
          ComfySchema.imagesOf(outputs),
          (image) => comfy("GetImage", image)
        )
      },
      Effect.mapError(({ message }) => new NoPostcard({ message })),
      (painting) => easel.withPermit(painting),
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(busy)
      })
    )
    return { postcard }
  })
)

const Tools = McpServer.toolkit(tools, {
  content: {
    postcard: Array.map((data) => ({
      type: "image",
      data,
      mimeType: "image/png"
    }))
  }
}).pipe(Layer.provide(Painter))

const Server = McpServer.layerStdio({
  name: "postcards",
  version: "1.0.0",
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: Tools
})

// What goes to stdout is for the agent, so logs go to stderr.
const Logs = Layer.succeed(Logger.LogToStderr, true)

Server.pipe(
  Layer.provide([Comfy, NodeServices.layer, Logs]),
  Layer.launch,
  NodeRuntime.runMain
)

/**
 * Watch ComfyUI's queue, and follow each prompt through it to the end,
 * whoever queued it. Runs until Ctrl-C.
 *
 *   bun run example examples/src/06-watch-the-queue.ts
 *
 * Queue something from ComfyUI's editor or another example while it runs.
 * The client reconnects by itself if ComfyUI restarts.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Option, Record, Result, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"

// A line for each state of the queue.
const describeQueue = (queue: ComfySchema.Queue) => {
  const running = Option.match(Array.head(queue.running), {
    onNone: () => "idle",
    onSome: (entry) => `running #${entry.queueNumber}`
  })
  return `${running}, ${queue.pending.length} pending`
}

// A line for each event of the running prompt.
const describeEvent = ComfySchema.RunEvent.match({
  Queued: ({ queueNumber }) => `  #${queueNumber} queued`,
  Started: () => "  started",
  Cached: ({ nodes }) => `  reused ${nodes.length} cached node(s)`,
  Executing: ({ nodeId }) => `  running node ${nodeId}`,
  Progress: ({ value, max }) => `    ${value}/${max}`,
  // ComfyUI reports every node that has started: running, finished or failed.
  ProgressState: ({ nodes }) => {
    const started = Record.values(nodes)
    return `    ${Array.countBy(started, (node) => node.state === "finished")} of ${started.length} started node(s) finished`
  },
  Preview: () => "    preview",
  Executed: ({ nodeId }) => `  node ${nodeId} finished`,
  Succeeded: () => "  done"
})

/**
 * Each prompt that comes to the front of the queue (running, or first to
 * run), once. `QueueStatus` sends the queue when it starts and after every
 * change, for as long as it is read.
 */
const promptsInTurn = (comfy: ComfyClient.ComfyClient["Service"]) =>
  comfy("QueueStatus").pipe(
    Stream.filterMap((queue) =>
      Result.fromOption(Array.head(Array.appendAll(queue.running, queue.pending)), () => undefined)
    ),
    // Only a different prompt is news; others join the queue meanwhile.
    Stream.changesWith((a, b) => a.promptId === b.promptId)
  )

/**
 * One line per change to the queue, and per event of the running prompt.
 * Exported so the examples' tests can read it.
 */
export const watchQueue = Stream.unwrap(
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const queue = Stream.map(comfy("QueueStatus"), (status) => describeQueue(status))

    // Follow each prompt to its end, one after another. `WatchPrompt` follows
    // a prompt queued by anyone (the editor, another program, this one) from
    // wherever it is: waiting, running, or already finished, so none is
    // missed while the one before it is still being followed. ComfyUI sends
    // a prompt's progress only to the client that queued it, so a prompt
    // queued elsewhere shows only that it was queued and how it ended.
    const events = promptsInTurn(comfy).pipe(
      Stream.flatMap(({ promptId }) =>
        comfy("WatchPrompt", { promptId }).pipe(
          Stream.map((event) => describeEvent(event)),
          // Someone else's prompt failing, or being cancelled, is news
          // here, not a reason to stop watching.
          Stream.catchTags({
            RunFailed: (error) => Stream.make(`  failed in node ${error.nodeId ?? "?"}: ${error.message}`),
            RunInterrupted: () => Stream.make("  interrupted"),
            PromptNotFound: () => Stream.empty
          })
        )
      )
    )
    return Stream.merge(queue, events)
  })
)

export const program = Stream.runForEach(watchQueue, (line) => Console.log(line))

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide(ComfyLive), NodeRuntime.runMain)
}

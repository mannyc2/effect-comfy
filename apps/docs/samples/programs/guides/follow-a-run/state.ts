// @name follow.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream, String } from "effect"
import { ComfyClient, PromptState } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const show = (share: number, text: string) => {
  const done = Math.round(share * 24)
  const bar = String.padEnd(String.repeat("█", done), 24, "░")
  return Console.log(bar, text)
}

const tell = PromptState.match({
  Queued: ({ queueNumber }) => show(0, `number ${queueNumber}`),
  Running: ({ activeNode, overallProgress = 0 }) =>
    show(overallProgress, activeNode?.title ?? ""),
  Succeeded: () => show(1, "done"),
  Failed: ({ failure }) => Console.log(failure.message),
  Interrupted: () => Console.log("stopped")
})

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("Run", { workflow }).pipe(
    PromptState.fold({ workflow }),
    Stream.runForEach((state) => tell(state))
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

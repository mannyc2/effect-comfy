// @name prompt.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { LanguageModel } from "effect/ai"
import * as Skills from "effect-comfy/skills"
import { Writer } from "./writer.ts"

const program = Effect.gen(function* () {
  const { text } = yield* LanguageModel.generateText({
    prompt: [
      { role: "system", content: Skills.systemMessage(Skills.krea2) },
      { role: "user", content: "a red sailboat at sunset" }
    ]
  })
  yield* Console.log(text)
})

program.pipe(Effect.provide(Writer), NodeRuntime.runMain)

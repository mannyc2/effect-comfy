// @name prompt.ts
// @file ink.md /data/files/ink.md
// @open ink.md
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem } from "effect"
import { Skill } from "effect/ai"
import * as Skills from "effect-comfy/skills"
import { write } from "./write.ts"
import { Writer } from "./writer.ts"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const ink = yield* Skill.fromFiles({
    "SKILL.md": yield* fs.readFileString("ink.md")
  })
  const skill = yield* Effect.fromOption(
    Skills.forModel("ink-wash_v2.safetensors", [...Skills.all, ink])
  )
  yield* Console.log(yield* write(skill, "a red sailboat"))
})

program.pipe(
  Effect.provide([Writer, NodeServices.layer]),
  NodeRuntime.runMain
)

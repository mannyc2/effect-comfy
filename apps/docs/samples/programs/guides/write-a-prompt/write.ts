import { Effect } from "effect"
import { LanguageModel, type Skill } from "effect/ai"
import * as Skills from "effect-comfy/skills"

/** Writes the prompt for a request as this skill says. */
export const write = (skill: Skill.Skill, request: string) =>
  Effect.map(
    LanguageModel.generateText({
      prompt: [
        { role: "system", content: Skills.systemMessage(skill) },
        { role: "user", content: request }
      ]
    }),
    ({ text }) => text
  )

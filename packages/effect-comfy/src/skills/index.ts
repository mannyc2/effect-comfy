/**
 * How to write a prompt for each picture and video model, as Effect `Skill`
 * values, and which one a model or a workflow needs.
 *
 * Each skill is a `skills/<model>/SKILL.md` file of the repository, which coding
 * agents install with `npx skills add mannyc2/effect-comfy --skill <model>`. The
 * package has their text in it, so it works in a browser as well.
 *
 * `systemMessage` gives what to tell any Effect `LanguageModel` or `Chat` that writes
 * with a skill, and `McpServer.skill` offers a skill over MCP.
 *
 * **Example** (Writing a prompt for a model)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { LanguageModel } from "effect/ai"
 * import * as Skills from "effect-comfy/skills"
 *
 * // Stands in for a real one, such as `ComfyLanguageModel`.
 * const model = LanguageModel.make({
 *   generateText: () =>
 *     Effect.succeed([
 *       { type: "text", text: "Two shopkeepers shake hands on a sunlit cobblestone street." },
 *       { type: "finish", reason: "stop", usage: { inputTokens: {}, outputTokens: {} } }
 *     ]),
 *   streamText: () => Stream.empty
 * })
 *
 * const { text } = await Effect.runPromise(
 *   LanguageModel.generateText({
 *     prompt: [
 *       { role: "system", content: Skills.systemMessage(Skills.krea2) },
 *       { role: "user", content: "two shopkeepers shaking hands" }
 *     ]
 *   }).pipe(Effect.provideServiceEffect(LanguageModel.LanguageModel, model))
 * )
 *
 * text // => "Two shopkeepers shake hands on a sunlit cobblestone street."
 * ```
 *
 * @since 0.0.17
 */

/**
 * The skill of every model, each by its name, and `all` of them.
 *
 * @since 0.0.17
 */
export * from "./Models.ts"

/**
 * Finding the skill for a model or a workflow.
 *
 * @since 0.0.17
 */
export * from "./Skills.ts"

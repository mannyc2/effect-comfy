/**
 * Bundled model prompt-writing Agent Skills (`krea2`, `mossImage`,
 * `flux3Klein`, `qwenImage21`), parsed as Effect `Skill` values from the
 * repository's `skills/<name>/SKILL.md` files.
 *
 * @since 0.0.17
 */
import { Array, Effect, type Option } from "effect"
import { Skill } from "effect/ai"
import * as Files from "./internal/files.ts"

const read = (markdown: string): Skill.Skill => Effect.runSync(Skill.fromFiles({ "SKILL.md": markdown }))

/**
 * Prompt-writing skill for Krea 2 (Apache-2.0, from Krea AI's `docs/expansion.txt`).
 *
 * **Example** (Using a skill with any Effect `LanguageModel`)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { LanguageModel } from "effect/ai"
 * import { krea2 } from "effect-comfy/skills"
 *
 * const model = LanguageModel.make({
 *   generateText: () =>
 *     Effect.succeed([
 *       { type: "text", text: "Two shopkeepers shaking hands on a sunlit cobblestone street." },
 *       { type: "finish", reason: "stop", usage: { inputTokens: {}, outputTokens: {} } }
 *     ]),
 *   streamText: () => {
 *     throw new Error("unused")
 *   }
 * })
 *
 * const written = await Effect.runPromise(
 *   LanguageModel.generateText({
 *     prompt: [
 *       { role: "system", content: krea2.instructions },
 *       { role: "user", content: "two shopkeepers shaking hands" }
 *     ]
 *   }).pipe(
 *     Effect.map((response) => response.text),
 *     Effect.provideServiceEffect(LanguageModel.LanguageModel, model)
 *   )
 * )
 *
 * krea2.frontmatter.name // => "krea-2"
 * written // => "Two shopkeepers shaking hands on a sunlit cobblestone street."
 * ```
 *
 * @since 0.0.17
 * @category skills
 */
export const krea2: Skill.Skill = /*#__PURE__*/ read(Files.krea2)

/**
 * Prompt-writing skill for MOSS-Image (Apache-2.0, adapted from OpenMOSS's
 * `moss-image-prompt-enhancer` skill).
 *
 * @since 0.0.17
 * @category skills
 */
export const mossImage: Skill.Skill = /*#__PURE__*/ read(Files.mossImage)

/**
 * Prompt-writing skill for FLUX 3 Klein (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const flux3Klein: Skill.Skill = /*#__PURE__*/ read(Files.flux3Klein)

/**
 * Prompt-writing skill for Qwen-Image 2.1 (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const qwenImage21: Skill.Skill = /*#__PURE__*/ read(Files.qwenImage21)

/**
 * All bundled model prompt-writing skills, in order.
 *
 * @since 0.0.17
 * @category skills
 */
export const all: ReadonlyArray<Skill.Skill> = [krea2, mossImage, flux3Klein, qwenImage21]

/**
 * Look up a bundled skill by its `frontmatter.name` (such as `"krea-2"` or
 * `"moss-image"`).
 *
 * **Example** (Finding a bundled skill by name)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { byName } from "effect-comfy/skills"
 *
 * Option.map(byName("krea-2"), (skill) => skill.frontmatter.license) // => Option.some("Apache-2.0")
 * byName("unknown-model") // => Option.none()
 * ```
 *
 * @since 0.0.17
 * @category lookup
 */
export const byName = (name: string): Option.Option<Skill.Skill> =>
  Array.findFirst(all, (skill) => skill.frontmatter.name === name)

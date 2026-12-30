/**
 * Prompt-writing Agent Skills for picture models, as Effect `Skill` values.
 *
 * Each skill corresponds to a `skills/<name>/SKILL.md` file in the repository
 * (installable by coding agents via `npx skills add mannyc2/effect-comfy --skill <name>`)
 * and is embedded in the package so it works in browsers and servers without
 * touching the filesystem.
 *
 * Pass a skill's `instructions` as the system message to any Effect
 * `LanguageModel`, start a multi-turn `Chat`, or expose it over MCP with
 * `McpServer.skill`.
 *
 * @since 0.0.13
 */

/**
 * Bundled model prompt-writing skills (`krea2`, `mossImage`, `flux3Klein`,
 * `qwenImage21`), exported directly so callers can write
 * `import { krea2 } from "effect-comfy/skills"`.
 *
 * @since 0.0.13
 */
export * from "./Skills.ts"

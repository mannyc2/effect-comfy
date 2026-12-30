import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Path, Record, Stream, String } from "effect"
import { Chat, LanguageModel, McpProtocol, McpServer, McpTest, type Prompt, Skill } from "effect/ai"
import { all, byName, flux3Klein, krea2, mossImage, qwenImage21 } from "../../src/skills/index.ts"

const expectedSkills = [
  ["krea-2", krea2, "Apache-2.0"],
  ["moss-image", mossImage, "Apache-2.0"],
  ["flux-3-klein", flux3Klein, "MIT"],
  ["qwen-image-2-1", qwenImage21, "MIT"]
] as const

layer(NodeServices.layer)("effect-comfy/skills", (itEffect) => {
  itEffect.effect("matches skills/<name>/SKILL.md on disk byte-for-byte", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..")
      const folders = Array.sort(yield* fs.readDirectory(path.join(root, "skills")), String.Order)
      assert.deepStrictEqual(
        folders,
        Array.sort(
          Array.map(all, (skill) => skill.frontmatter.name),
          String.Order
        )
      )
      for (const [name, skill, license] of expectedSkills) {
        const raw = yield* fs.readFileString(path.join(root, "skills", name, "SKILL.md"))
        const parsed = yield* Skill.fromFiles({ "SKILL.md": raw })
        assert.deepStrictEqual(skill, parsed)
        assert.strictEqual(skill.frontmatter.name, name)
        assert.strictEqual(skill.frontmatter.license, license)
        assert.isTrue(Option.isSome(Record.get(skill.frontmatter.metadata ?? {}, "version")))
        if (license === "Apache-2.0") {
          assert.isTrue(yield* fs.exists(path.join(root, "skills", name, "LICENSE")))
          assert.isTrue(Option.isSome(Record.get(skill.frontmatter.metadata ?? {}, "source")))
        }
      }
    })
  )
})

describe("effect-comfy/skills usage", () => {
  it("looks up every bundled skill by name and returns none for unknown names", () => {
    for (const [name, skill] of expectedSkills) {
      assert.deepStrictEqual(byName(name), Option.some(skill))
    }
    assert.isTrue(Option.isNone(byName("not-a-model")))
    assert.isTrue(Option.isNone(byName("toString")))
  })

  it.effect("works with Effect Chat for multi-turn refinement", () =>
    Effect.gen(function* () {
      const asked: Array<Prompt.Prompt> = []
      const replies = ["Two shopkeepers shake hands on a brick street.", "Two shopkeepers shake hands at night."]
      const model = yield* LanguageModel.make({
        generateText: (options) =>
          Effect.sync(() => {
            const index = asked.push(options.prompt) - 1
            return [
              { type: "text" as const, text: Option.getOrElse(Array.get(replies, index), () => "") },
              { type: "finish" as const, reason: "stop" as const, usage: { inputTokens: {}, outputTokens: {} } }
            ]
          }),
        streamText: () => Stream.empty
      })
      const chat = yield* Chat.fromPrompt([{ role: "system", content: krea2.instructions }])
      const first = yield* chat
        .generateText({ prompt: "Two shopkeepers shaking hands." })
        .pipe(Effect.provideService(LanguageModel.LanguageModel, model))
      const second = yield* chat
        .generateText({ prompt: "Make it night." })
        .pipe(Effect.provideService(LanguageModel.LanguageModel, model))

      assert.strictEqual(first.text, replies[0])
      assert.strictEqual(second.text, replies[1])
      assert.deepStrictEqual(
        Array.map(asked[1]?.content ?? [], (message) => message.role),
        ["system", "user", "assistant", "user"]
      )
    })
  )

  it.effect("serves a bundled skill over MCP via McpServer.skill", () =>
    Effect.gen(function* () {
      const client = yield* McpTest.makeClient(
        McpServer.skill(krea2, { uri: "skill://effect-comfy/krea-2/SKILL.md" }),
        {
          protocols: [McpProtocol.v2025_11_25]
        }
      )
      const { resources } = yield* client.listResources()
      const firstUri = Option.getOrElse(
        Option.map(Array.head(resources), (resource) => resource.uri),
        () => ""
      )
      assert.strictEqual(firstUri, "skill://effect-comfy/krea-2/SKILL.md")
      const { contents } = yield* client.readResource({ uri: firstUri })
      const content = Option.getOrUndefined(Array.head(contents))
      const text = content !== undefined && "text" in content ? content.text : ""
      assert.include(text, "expert prompt engineer")
    }).pipe(Effect.scoped)
  )
})

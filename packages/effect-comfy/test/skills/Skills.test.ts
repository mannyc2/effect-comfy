import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Stream, String } from "effect"
import { Chat, LanguageModel, McpProtocol, McpServer, McpTest, type Prompt, Skill } from "effect/ai"
import * as Skills from "../../src/skills/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"

const nameOf = (skill: Option.Option<Skill.Skill>): string =>
  Option.match(skill, { onNone: () => "none", onSome: ({ frontmatter }) => frontmatter.name })

const mine = (name: string, metadata: Readonly<Record<string, string>>): Skill.Skill =>
  Skill.make({ frontmatter: { name, description: "Mine.", metadata }, instructions: "Write.", files: {} })

/** A workflow that draws with these models, one after the other. */
const drawing = (
  models: ReadonlyArray<string>,
  clipTypes: ReadonlyArray<string>,
  saves = "SaveImage"
): ApiWorkflow.ApiWorkflow => ({
  ...Record.fromEntries(
    Array.map(clipTypes, (type, index) => [
      `clip${index}`,
      { class_type: "CLIPLoader", inputs: { clip_name: "text.safetensors", type } }
    ])
  ),
  ...Record.fromEntries(
    Array.flatMap(models, (model, index) => [
      [`model${index}`, { class_type: "UNETLoader", inputs: { unet_name: model, weight_dtype: "default" } }],
      [
        `sampler${index}`,
        {
          class_type: "KSampler",
          inputs: {
            model: [`model${index}`, 0],
            positive: ["text", 0],
            negative: ["text", 0],
            latent_image: index === 0 ? ["empty", 0] : [`sampler${index - 1}`, 0],
            seed: 1,
            steps: 8,
            cfg: 1,
            sampler_name: "euler",
            scheduler: "simple",
            denoise: index === 0 ? 1 : 0.5
          }
        }
      ]
    ])
  ),
  text: { class_type: "CLIPTextEncode", inputs: { clip: ["clip0", 0], text: "a cat" } },
  empty: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
  decode: { class_type: "VAEDecode", inputs: { samples: [`sampler${models.length - 1}`, 0], vae: ["vae", 0] } },
  vae: { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
  save: { class_type: saves, inputs: { images: ["decode", 0], filename_prefix: "cat" } }
})

/** A workflow that draws in a loop of someone's own. */
const looped = (file: string) => ({
  load: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: file } },
  draw: { class_type: "SomeonesLoop", inputs: { everything: ["load", 0] } },
  save: { class_type: "SaveImage", inputs: { images: ["draw", 0], filename_prefix: "cat" } }
})

describe("the skill for a model", () => {
  it.each([
    ["krea2_turbo_fp8_scaled.safetensors", "krea-2"],
    ["Krea2/Krea-2-raw.safetensors", "krea-2"],
    ["Krea 2 Medium", "krea-2"],
    ["krea2.5_turbo.safetensors", "none"],
    ["krea-2-5.safetensors", "none"],
    ["krea20.safetensors", "none"],
    ["flux-2-klein-9b.safetensors", "flux-2-klein"],
    ["flux3-image-klein-base-int8-convrot.safetensors", "flux-3-klein"],
    ["flux2_dev_fp8mixed.safetensors", "none"],
    ["ltx-2.3-22b-dev-fp8.safetensors", "ltx-2-3"],
    ["ltx-2.5-22b-distilled.safetensors", "ltx-2-5"],
    ["ltx-2.4-22b.safetensors", "none"],
    ["minimax_h3_fl2va_pruned_int8_convrot.safetensors", "minimax-h3"],
    ["minimax_h3_image_pruned_int8_convrot.safetensors", "minimax-h3-image"],
    ["qwen_image_2.1_int8_convrot.safetensors", "qwen-image-2-1"],
    ["qwen_image_2512_fp8_e4m3fn.safetensors", "qwen-image"],
    ["qwen_image_edit_2511_bf16.safetensors", "none"],
    ["my_krea2_mix.safetensors", "none"],
    ["constructor", "none"],
    ["", "none"]
  ])("%s: %s", (model, expected) => {
    assert.strictEqual(nameOf(Skills.forModel(model)), expected)
  })

  it("is none when two skills fit as well, and the later of two with one name", () => {
    const rival = mine("my-krea", { "model-files": "Krea-2" })
    const turbo = mine("my-krea-turbo", { "model-files": "other thing, krea2 turbo" })
    const own = mine("krea-2", { "model-files": "krea 2" })
    assert.deepStrictEqual(Skills.forModel("krea2_turbo.safetensors", [...Skills.all, rival]), Option.none())
    assert.deepStrictEqual(Skills.forModel("krea2_turbo.safetensors", [...Skills.all, turbo]), Option.some(turbo))
    assert.deepStrictEqual(Skills.forModel("krea2_turbo.safetensors", [...Skills.all, own]), Option.some(own))
    assert.deepStrictEqual(Skills.byName("krea-2", [...Skills.all, own]), Option.some(own))
  })

  it("is none for a skill that says nothing of models", () => {
    const silent = mine("silent", {})
    assert.deepStrictEqual(Skills.forModel("krea2.safetensors", [silent]), Option.none())
    assert.deepStrictEqual(
      Skills.forModel("krea2.safetensors", [mine("blank", { "model-files": " , -" })]),
      Option.none()
    )
  })
})

describe("the skill for a workflow", () => {
  it.each<
    readonly [
      what: string,
      models: ReadonlyArray<string>,
      clipTypes: ReadonlyArray<string>,
      expected: string,
      saves: string
    ]
  >([
    ["its model's", ["krea2_turbo.safetensors"], ["krea2"], "krea-2", "SaveImage"],
    [
      "that of two models that share one",
      ["wan2.2_t2v_high_noise_14B.safetensors", "wan2.2_t2v_low_noise_14B.safetensors"],
      ["wan"],
      "wan-2-2",
      "SaveAnimatedWEBP"
    ],
    [
      "none for a picture that a video model draws",
      ["wan2.2_t2v_high_noise_14B.safetensors"],
      ["wan"],
      "none",
      "SaveImage"
    ],
    [
      "none for models of different skills",
      ["krea2.safetensors", "z_image.safetensors"],
      ["krea2"],
      "none",
      "SaveImage"
    ],
    [
      "none when one of its models has none",
      ["krea2.safetensors", "someones_refiner.safetensors"],
      ["krea2"],
      "none",
      "SaveImage"
    ],
    ["by the text encoder, for a name nobody knows", ["my_mix_v3.safetensors"], ["krea2"], "krea-2", "SaveImage"],
    [
      "none for another version, whatever the text encoder",
      ["krea2.5_turbo.safetensors"],
      ["krea2"],
      "none",
      "SaveImage"
    ],
    ["none for text encoders of two types", ["my_mix_v3.safetensors"], ["krea2", "moss_image"], "none", "SaveImage"],
    ["none for a text encoder that several models have", ["my_mix_v3.safetensors"], ["wan"], "none", "SaveImage"]
  ])("is %s", (_, models, clipTypes, expected, saves) => {
    assert.strictEqual(nameOf(Skills.forWorkflow(drawing(models, clipTypes, saves))), expected)
  })

  it("is chosen among the skills it is given", () => {
    const own = mine("my-mix", { "model-files": "my mix" })
    const workflow = drawing(["my_mix_v3.safetensors"], ["krea2"])
    assert.deepStrictEqual(Skills.forWorkflow(workflow, { skills: [...Skills.all, own] }), Option.some(own))
    assert.deepStrictEqual(Skills.forWorkflow(workflow, { skills: [] }), Option.none())
  })

  it("is found by the file it loads where nothing tells which model draws", () => {
    assert.strictEqual(nameOf(Skills.forWorkflow(looped("sensenova_u1.6_8b_mot.safetensors"))), "sensenova-u1")
    assert.strictEqual(nameOf(Skills.forWorkflow(looped("my_mix.safetensors"))), "none")
  })
})

describe("a skill", () => {
  it("is found by its name", () => {
    assert.isTrue(Array.every(Skills.all, (skill) => Option.contains(Skills.byName(skill.frontmatter.name), skill)))
    assert.deepStrictEqual(Skills.byName("toString"), Option.none())
  })

  it("tells a language model its instructions, and what its files say", () => {
    const { frontmatter, instructions } = Skills.krea2
    assert.isTrue(Array.every(Skills.all, (skill) => Skills.systemMessage(skill) === skill.instructions))
    const told = Skills.systemMessage(
      Skill.make({
        frontmatter,
        instructions,
        files: { "a.txt": "First.", "b.png": new Uint8Array([1]), "c.md": "Last." }
      })
    )
    assert.match(
      told,
      /<file path="a\.txt">\nFirst\.\n<\/file>\n\n<file path="c\.md">\nLast\.\n<\/file>\n\nYou cannot open files/
    )
    assert.isTrue(String.startsWith(told, instructions))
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
      const chat = yield* Chat.fromPrompt([{ role: "system", content: Skills.krea2.instructions }])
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
        McpServer.skill(Skills.krea2, { uri: "skill://effect-comfy/krea-2/SKILL.md" }),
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

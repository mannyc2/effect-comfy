import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, Stream, String } from "effect"
import { Chat, DecisionModel, LanguageModel, McpProtocol, McpServer, McpTest, type Prompt, Skill } from "effect/ai"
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
    ["qwen-image-Q4_K_M.gguf", "qwen-image"],
    ["qwen-image-2512-Q8_0.gguf", "qwen-image"],
    ["krea2-turbo-Q4_0.gguf", "krea-2"],
    ["Qwen-Image", "qwen-image"],
    ["Qwen-Image-3", "none"],
    ["Wan 2.2", "wan-2-2"],
    ["SenseNova-U1", "sensenova-u1"],
    ["minimax_h3_image_2_int8.safetensors", "none"],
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
    ["none for a relative with a name of its own", ["krea3_turbo.safetensors"], ["krea2"], "none", "SaveImage"],
    ["none for a video that a picture model begins", ["krea2_turbo.safetensors"], ["krea2"], "none", "SaveVideo"],
    ["none for text encoders of two types", ["my_mix_v3.safetensors"], ["krea2", "moss_image"], "none", "SaveImage"],
    ["none for a text encoder that several models have", ["my_mix_v3.safetensors"], ["wan"], "none", "SaveImage"]
  ])("is %s", (_, models, clipTypes, expected, saves) => {
    assert.strictEqual(nameOf(Skills.forWorkflow(drawing(models, clipTypes, saves))), expected)
  })

  it.each<readonly [what: string, node: ApiWorkflow.ApiNode, expected: string]>([
    [
      "an encoder that sees the picture",
      { class_type: "TextEncodeKreaEdit", inputs: { "images.image_1": ["photo", 0], prompt: "a red hat" } },
      "none"
    ],
    ["a reference", { class_type: "ReferenceLatent", inputs: { latent: ["photo", 0] } }, "none"],
    [
      "a language model that looks at the picture",
      { class_type: "TextGenerateV2", inputs: { "images.image1": ["photo", 0], prompt: "Describe it." } },
      "krea-2"
    ],
    ["outlines to keep to", { class_type: "ControlNetApplyAdvanced", inputs: { image: ["photo", 0] } }, "krea-2"],
    ["an encoder without a picture", { class_type: "TextEncodeKreaEdit", inputs: { prompt: "a red hat" } }, "krea-2"]
  ])("is none for a workflow that changes a given picture: %s", (_, node, expected) => {
    const workflow = {
      ...drawing(["krea2_turbo.safetensors"], ["krea2"]),
      photo: { class_type: "LoadImage", inputs: { image: "photo.png" } },
      node
    }
    assert.strictEqual(nameOf(Skills.forWorkflow(workflow)), expected)
    const editor = mine("krea-edit", { "model-files": "krea 2 turbo", makes: "image, edit" })
    assert.strictEqual(nameOf(Skills.forWorkflow(workflow, { skills: [...Skills.all, editor] })), "krea-edit")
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
    // Its picture and its video are not of one model.
    const both = {
      ...looped("sensenova_u1.6_8b_mot.safetensors"),
      move: { class_type: "SomeonesVideoNode", inputs: { image: ["draw", 0], prompt: "It moves." } },
      film: { class_type: "SaveVideo", inputs: { video: ["move", 0] } }
    }
    assert.strictEqual(nameOf(Skills.forWorkflow(both)), "none")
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

/** A model that decides on this one, and what it was asked. */
const deciding = (label: string) => {
  const asked: Array<DecisionModel.ProviderOptions> = []
  const model = DecisionModel.make({
    decide: (options) => {
      asked.push(options)
      const [decision] = Record.values(options.decisions)
      const labels = decision !== undefined && Predicate.isTagged(decision, "Classify") ? decision.criteria : {}
      return Effect.succeed({
        answers: {
          model: {
            _tag: "Classify",
            label,
            probabilities: Record.map(labels, (_, each) => (each === label ? 1 : 0))
          }
        },
        usage: { inputTokens: undefined, outputTokens: undefined }
      })
    }
  })
  return {
    asked,
    on: <A, E>(program: Effect.Effect<A, E, DecisionModel.DecisionModel>) =>
      Effect.provideServiceEffect(program, DecisionModel.DecisionModel, model)
  }
}

describe("the skill for a request", () => {
  it("is chosen among those for the models that there are, each once", () => {
    const files = ["krea2_raw.safetensors", "sd15.safetensors", "ideogram_4.6.safetensors", "krea2_turbo.safetensors"]
    const own = mine("ink-1", { "model-files": "ink 1" })
    assert.deepStrictEqual(
      Array.map(Skills.forModels(files), ({ frontmatter }) => frontmatter.name),
      ["ideogram-4", "krea-2"]
    )
    assert.deepStrictEqual(Skills.forModels(["ink1.safetensors", ...files], [own]), [own])
    assert.deepStrictEqual(Skills.forModels([]), [])
    assert.deepStrictEqual(Skills.forModels(files, [Skills.krea2, ...Skills.all]), [Skills.krea2, Skills.ideogram4])
  })

  it.effect("is the one that the model decides on, by the descriptions alone", () =>
    Effect.gen(function* () {
      const { asked, on } = deciding("ideogram-4")
      const chosen = yield* on(Skills.choose("a poster that says HARBOR JAZZ", [Skills.krea2, Skills.ideogram4]))
      assert.strictEqual(nameOf(chosen), "ideogram-4")
      assert.deepStrictEqual(
        Array.map(asked, ({ decisions, state }) => [
          state,
          Array.map(Record.values(decisions), (each) => ("criteria" in each ? each.criteria : undefined))
        ]),
        [
          [
            { request: "a poster that says HARBOR JAZZ" },
            [
              {
                "krea-2": Skills.krea2.frontmatter.description,
                "ideogram-4": Skills.ideogram4.frontmatter.description
              }
            ]
          ]
        ]
      )
    })
  )

  it.effect("needs no model when there is nothing to choose", () =>
    Effect.gen(function* () {
      const { asked, on } = deciding("krea-2")
      const later = mine("krea-2", {})
      assert.deepStrictEqual(yield* on(Skills.choose("a cat", [])), Option.none())
      assert.deepStrictEqual(yield* on(Skills.choose("a cat", [Skills.krea2])), Option.some(Skills.krea2))
      assert.deepStrictEqual(yield* on(Skills.choose("a cat", [Skills.krea2, later])), Option.some(later))
      assert.deepStrictEqual(asked, [])
    })
  )
})

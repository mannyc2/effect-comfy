import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { GalleryEntry, GalleryName } from "../../src/ComfySchema.ts"
import { searchTemplates } from "../../src/internal/templateSearch.ts"

type Said = Omit<(typeof GalleryEntry.cases.Builtin)["Type"], "_tag" | "name">

const template = (title: string, said: Said = {}): GalleryEntry =>
  GalleryEntry.cases.Builtin.make({ name: GalleryName.make(String.replaceAll(title, " ", "_")), title, ...said })

const example = (module: string, name: string): GalleryEntry =>
  GalleryEntry.cases.Custom.make({ name: GalleryName.make(name), module: GalleryName.make(module) })

const names = (
  gallery: ReadonlyArray<GalleryEntry>,
  query: string,
  options: { readonly localOnly?: boolean; readonly limit?: number } = {}
) => Array.map(searchTemplates(gallery, { query, ...options }), ({ name }) => name)

describe("searchTemplates", () => {
  it("looks in the title, description, tags and models, and in the title most", () => {
    const gallery = [
      template("Sharpen", { description: "Sharpen a blurry portrait" }),
      template("Portrait", { description: "Paint a face" }),
      template("Faces", { tags: ["Portrait"] }),
      template("Heads", { models: ["Portrait XL"] }),
      template("Landscape", { description: "Paint a hill" })
    ]
    const found = names(gallery, "portrait")
    assert.strictEqual(found[0], "Portrait")
    assert.deepStrictEqual(Array.sort(found, String.Order), ["Faces", "Heads", "Portrait", "Sharpen"])
  })

  it("puts a workflow with the rarer word first", () => {
    const gallery = [template("Image to Video"), template("Image to Sketch"), template("Image to Vector")]
    assert.strictEqual(names(gallery, "video image")[0], "Image_to_Video")
    assert.strictEqual(names(gallery, "vector image")[0], "Image_to_Vector")
  })

  it.each([
    "upscale upscales upscaled upscaling upscaler upscalers",
    "segment segments segmented segmentation",
    "caption captions captioned captioning",
    "transfer transfers transferred transferring",
    "render renders rendered rendering renderings",
    "generate generator generating generation generations",
    "replace replacing replacement replacements",
    "remove removing removal",
    "movie movies",
    "story stories",
    "sky skies",
    "eye eyes",
    "add adds adding",
    "ad ads",
    "box boxes",
    "matte mattes matting",
    "poster posters"
  ])("takes words that differ only in their endings as one: %s", (forms) => {
    const words = String.split(forms, " ")
    const gallery = Array.map(words, (word) => template(word))
    for (const word of words) {
      assert.sameMembers([...names(gallery, word)], words)
    }
  })

  it.each([
    ["anime", "animate"],
    ["flow", "flower"],
    ["post", "poster"],
    ["transform", "transfer"]
  ])("tells %s from %s", (one, other) => {
    const gallery = [template(one), template(other)]
    assert.deepStrictEqual(names(gallery, one), [one])
    assert.deepStrictEqual(names(gallery, other), [other])
  })

  it("tells text to speech from speech to text", () => {
    const gallery = [template("Speech to Text"), template("Text to Speech")]
    assert.strictEqual(names(gallery, "text to speech")[0], "Text_to_Speech")
    assert.strictEqual(names(gallery, "speech to text")[0], "Speech_to_Text")
  })

  it("spells out what people write short, also in a template's name", () => {
    const gallery = [template("Text to Image"), template("Image to Video"), template("Lip Sync")]
    assert.strictEqual(names(gallery, "txt2img")[0], "Text_to_Image")
    assert.strictEqual(names(gallery, "I2V")[0], "Image_to_Video")
    assert.strictEqual(names(gallery, "image2video")[0], "Image_to_Video")
    assert.strictEqual(names(gallery, "text2Image")[0], "Text_to_Image")
    assert.strictEqual(names([template("Image to 3D"), ...gallery], "img23d")[0], "Image_to_3D")
    assert.deepStrictEqual(names(gallery, "lipsync"), ["Lip_Sync"])
    // Its parts are no sides of a task.
    assert.deepStrictEqual(names([template("Klein to Flux")], "flux2klein"), [])
    const named = GalleryEntry.cases.Builtin.make({ name: GalleryName.make("api_kling_i2v") })
    assert.deepStrictEqual(names([named, template("Poster")], "image to video"), ["api_kling_i2v"])
  })

  it("takes no notice of what follows an apostrophe", () => {
    const gallery = [template("Dog Portrait"), template("S Curve"), template("AI Avatar")]
    assert.deepStrictEqual(names(gallery, "my dog's hat"), ["Dog_Portrait"])
    assert.deepStrictEqual(names(gallery, "my dog\u{2019}s hat"), ["Dog_Portrait"])
    assert.deepStrictEqual(names(gallery, "an 'AI' hat"), ["AI_Avatar"])
  })

  it("finds a version with its model's name or after it", () => {
    const gallery = [template("Wan2.1 Video"), template("Wan 2.2 Video"), template("Flux2 Edit")]
    assert.strictEqual(names(gallery, "wan2.2")[0], "Wan_2.2_Video")
    assert.strictEqual(names(gallery, "wan 2.1")[0], "Wan2.1_Video")
    assert.deepStrictEqual(names(gallery, "flux 2"), ["Flux2_Edit"])
  })

  it("finds an example of a custom node by its name and the node's", () => {
    const gallery = [
      example("ComfyUI-WanVideoWrapper", "wanvideo_WanAnimate_example_01"),
      example("ComfyUI-LTXVideo", "low_vram")
    ]
    assert.deepStrictEqual(names(gallery, "wan animate"), ["wanvideo_WanAnimate_example_01"])
    assert.deepStrictEqual(names(gallery, "low vram"), ["low_vram"])
    assert.deepStrictEqual(names(gallery, "ltxvideo"), ["low_vram"])
  })

  it("puts what is used more first when both fit, and not when only the other does", () => {
    const gallery = [
      template("Krea Text to Image", { usage: 12 }),
      template("Lens Text to Image", { usage: 9000 }),
      template("Lens Image to Video", { usage: 9000 })
    ]
    assert.deepStrictEqual(Array.take(names(gallery, "text to image"), 2), ["Lens_Text_to_Image", "Krea_Text_to_Image"])
    assert.strictEqual(names(gallery, "krea text to image")[0], "Krea_Text_to_Image")
    assert.strictEqual(names([template("Text to Image", { usage: -5 })], "text to image").length, 1)
  })

  it("leaves out templates with partner nodes when asked to", () => {
    const gallery = [
      template("Kling Image to Video", { apiNodes: true }),
      template("Wan Image to Video", { apiNodes: false }),
      template("LTX Image to Video"),
      example("ComfyUI-LTXVideo", "image_to_video")
    ]
    assert.strictEqual(names(gallery, "image to video").length, 4)
    assert.deepStrictEqual(Array.sort(names(gallery, "image to video", { localOnly: true }), String.Order), [
      "LTX_Image_to_Video",
      "Wan_Image_to_Video",
      "image_to_video"
    ])
  })

  it("gives ten, or as many as asked for", () => {
    const gallery = Array.makeBy(20, (index) => template(`Poster ${index}`))
    assert.strictEqual(names(gallery, "poster").length, 10)
    assert.strictEqual(names(gallery, "poster", { limit: 3 }).length, 3)
    assert.strictEqual(names(gallery, "poster", { limit: 100 }).length, 20)
  })

  it("finds nothing for words that say nothing, or that no workflow has", () => {
    const gallery = [template("How to make a poster", { description: "Make it what you want" })]
    assert.deepStrictEqual(names(gallery, ""), [])
    assert.deepStrictEqual(names(gallery, "I want to make something"), [])
    assert.deepStrictEqual(names(gallery, "constructor toString"), [])
    assert.deepStrictEqual(names([], "poster"), [])
  })

  it("takes a query of any length", () => {
    const gallery = [template("Poster"), template("Constructor")]
    const long = Array.join(
      Array.makeBy(20_000, (index) => `word${index}`),
      " "
    )
    assert.deepStrictEqual(names(gallery, `${long} poster`), ["Poster"])
    assert.deepStrictEqual(names(gallery, `poster${String.repeat("ing", 20_000)}`), [])
    assert.deepStrictEqual(names(gallery, "constructor toString"), ["Constructor"])
  })
})

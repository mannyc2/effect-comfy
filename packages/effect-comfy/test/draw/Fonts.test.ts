import { NodeServices } from "@effect/platform-node"
import { Fonts, WorkflowImage } from "../../src/draw/index.ts"
import * as Text from "@effect-diagram/text/Text"
import { assert, describe, it, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  PlatformError,
  Ref,
  Result,
  String
} from "effect"
import { Base64 } from "effect/encoding"
import * as Typeset from "../../src/draw/internal/typeset.ts"
import { viewOf } from "./samples.ts"

const note = (text: string) => viewOf({ nodes: [{ id: 1, type: "Note", widgets_values: [text], size: [600, 200] }] })

// The weight that a TrueType file in a data URL says it has: the third number of
// its table `OS/2`, which the directory after its first 12 bytes says the place of.
const weightOf = (url: string): number => {
  const bytes = Result.getOrThrow(Base64.decode(String.slice(url, String.length("data:font/ttf;base64,"))))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries = Array.makeBy(view.getUint16(4), (index) => 12 + 16 * index)
  const entry = Array.findFirst(entries, (at) => new TextDecoder().decode(bytes.subarray(at, at + 4)) === "OS/2")
  return view.getUint16(view.getUint32(Option.getOrThrow(entry) + 8) + 4)
}

// What `systemFiles` finds on a machine that keeps just these files.
const having = (...files: ReadonlyArray<string>) =>
  Effect.provideService(
    Fonts.systemFiles,
    FileSystem.FileSystem,
    FileSystem.makeNoop({ exists: (file) => Effect.succeed(Array.contains(files, file)) })
  )

describe("text in several typefaces", () => {
  it("cuts a line where it needs another typeface", () => {
    assert.deepStrictEqual(Typeset.stretches("masterpiece, 1girl", Fonts.mono), [
      { text: "masterpiece, 1girl", family: Fonts.mono }
    ])
    assert.deepStrictEqual(Typeset.stretches("\u{63D0}\u{793A}\u{8BCD} CLIP \u{D55C}\u{AD6D}\u{C5B4}!", Fonts.sans), [
      { text: "\u{63D0}\u{793A}\u{8BCD}", family: Fonts.wide },
      { text: " CLIP ", family: Fonts.sans },
      { text: "\u{D55C}\u{AD6D}\u{C5B4}", family: Fonts.korean },
      { text: "!", family: Fonts.sans }
    ])
    // Chinese and Korean side by side, and the marks that Chinese ends with.
    assert.deepStrictEqual(Typeset.stretches("\u{D55C}\u{6F22}\u{3002}", Fonts.sans), [
      { text: "\u{D55C}", family: Fonts.korean },
      { text: "\u{6F22}\u{3002}", family: Fonts.wide }
    ])
    // Arabic runs from right to left, so what stands between its words stays with them.
    assert.deepStrictEqual(Typeset.stretches("a \u{642}\u{637}\u{60C} 3 \u{643}\u{644}!", Fonts.sans), [
      { text: "a ", family: Fonts.sans },
      { text: "\u{642}\u{637}\u{60C} 3 \u{643}\u{644}", family: Fonts.other },
      { text: "!", family: Fonts.sans }
    ])
  })

  it("sets an emoji without what only shapes it, and a line of box drawing in the face that has it", () => {
    // A red heart (a symbol and the selector that makes it an emoji), and a
    // family joined by zero-width joiners.
    assert.deepStrictEqual(Typeset.stretches("\u{2764}\u{FE0F}ok", Fonts.sans), [
      { text: "\u{2764}", family: Fonts.emoji },
      { text: "ok", family: Fonts.sans }
    ])
    assert.deepStrictEqual(Typeset.stretches("\u{251C}\u{2500} a", Fonts.mono), [
      { text: "\u{251C}\u{2500} a", family: Fonts.mono }
    ])
  })
})

layer(Layer.provideMerge(Fonts.layer, NodeServices.layer))("Fonts", (fonts) => {
  // A PNG is drawn with the file whose own weight CSS picks for the one asked
  // for, so text has to be measured with that.
  fonts.effect("measures text of any weight with the file it is drawn with", () =>
    Effect.gen(function* () {
      const { inline } = yield* Text.Fonts
      const measure = yield* Typeset.measure
      const setIn = (style: "normal" | "italic") =>
        Effect.forEach([300, 400, 401, 500, 501, 700, 900], (weight) => {
          const font = { family: Fonts.sans, size: 100, style, weight }
          const { width } = measure({ text: "a soft face", font })
          return Effect.map(inline(font), ({ src = "" }) => [weightOf(src), Math.round(width)])
        })
      const [regular, medium, bold] = [
        [400, 503],
        [500, 508],
        [700, 515]
      ]
      assert.deepStrictEqual(yield* setIn("normal"), [regular, regular, medium, medium, bold, bold, bold])
      const [slanted, boldSlanted] = [
        [400, 514],
        [700, 527]
      ]
      assert.deepStrictEqual(yield* setIn("italic"), [
        ...Array.makeBy(4, () => slanted),
        ...Array.makeBy(3, () => boldSlanted)
      ])
    })
  )

  fonts.effect("measures Chinese and Korean without a file for either", () =>
    Effect.gen(function* () {
      const measure = yield* Typeset.measure
      const width = (text: string, family: string) => measure({ text, font: { family, size: 10, weight: 400 } }).width
      assert.closeTo(width("\u{63D0}\u{793A}\u{8BCD}", Fonts.wide), 30, 0.01)
      assert.closeTo(width("\u{D55C}\u{AD6D}\u{C5B4}", Fonts.korean), 27, 0.5)
    })
  )

  fonts.effect("keeps the forms with which Inter writes a size, such as 1024x1024", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = path.join(import.meta.dirname, "../../fonts")
      const files = Array.filter(yield* fs.readDirectory(folder), (name) => String.startsWith(name, "inter-"))
      assert.lengthOf(files, 5)
      for (const file of files) {
        // Its table of substitutions, and in it the contextual ones.
        const text = new TextDecoder("latin1").decode(yield* fs.readFile(path.join(folder, file)))
        assert.isTrue(String.includes(text, "GSUB") && String.includes(text, "calt"), file)
      }
    })
  )

  const missing = Effect.fnUntraced(function* (text: string, files: Fonts.Files) {
    return Fonts.missing(yield* WorkflowImage.scene(yield* note(text)), files)
  })

  fonts.effect("tells which text a PNG leaves blank for lack of a file", () =>
    Effect.gen(function* () {
      const cat = "\u{732B} \u{ACE0}\u{C591}\u{C774}"
      assert.deepStrictEqual(yield* missing("a cat", Fonts.noFiles), [])
      assert.deepStrictEqual(yield* missing(cat, Fonts.noFiles), ["wide", "korean"])
      assert.deepStrictEqual(yield* missing(cat, { ...Fonts.noFiles, wide: Option.some("han.ttc") }), ["korean"])
      assert.deepStrictEqual(yield* missing("\u{732B}", Fonts.noFiles), ["wide"])
      assert.deepStrictEqual(yield* missing("\u{ACE0}", Fonts.noFiles), ["korean"])
    })
  )

  fonts.effect.each<readonly [script: string, text: string, lacks: ReadonlyArray<keyof Fonts.Files>]>([
    ["Greek and Cyrillic", "\u{3B3}\u{3AC}\u{3C4}\u{3B1} \u{43A}\u{43E}\u{442}", []],
    ["Vietnamese", "con m\u{E8}o \u{111}\u{1EB9}p", []],
    ["Arabic", "\u{642}\u{637}\u{629}", ["other"]],
    ["Hebrew", "\u{5D7}\u{5EA}\u{5D5}\u{5DC}", ["other"]],
    ["Thai", "\u{E41}\u{E21}\u{E27}", ["other"]],
    ["Hindi", "\u{92C}\u{93F}\u{932}\u{94D}\u{932}\u{940}", ["other"]],
    ["Georgian", "\u{10D9}\u{10D0}\u{10E2}\u{10D0}", ["other"]],
    ["halfwidth katakana", "\u{FF88}\u{FF7A}", ["wide"]],
    ["Korean in separate letters", "\u{1100}\u{1169}", ["korean"]]
  ])("tells whether %s needs a file", ([, text, lacks]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* missing(text, Fonts.noFiles), lacks)
      const file = Option.some("every.ttf")
      assert.deepStrictEqual(yield* missing(text, { wide: file, korean: file, other: file }), [])
    })
  )

  fonts.effect("finds the files a system keeps, one that has all three languages for both", () =>
    Effect.gen(function* () {
      const noto = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
      assert.deepStrictEqual(yield* having(noto), { wide: Option.some(noto), korean: Option.some(noto) })
      assert.deepStrictEqual(yield* having("/System/Library/Fonts/Hiragino Sans GB.ttc"), {
        wide: Option.some("/System/Library/Fonts/Hiragino Sans GB.ttc"),
        korean: Option.none()
      })
      assert.deepStrictEqual(yield* having(), Fonts.noFiles)
      // One it may not look at counts as one it does not have.
      const refused = PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "exists" })
      const guarded = FileSystem.makeNoop({ exists: () => Effect.fail(refused) })
      assert.deepStrictEqual(
        yield* Effect.provideService(Fonts.systemFiles, FileSystem.FileSystem, guarded),
        Fonts.noFiles
      )
    })
  )

  fonts.effect("reads a file when text first needs it, and once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // Any TrueType file does, so long as nothing else reads it.
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "han.ttf")
      yield* fs.copyFile(path.join(import.meta.dirname, "../../fonts/dejavu-sans-mono.ttf"), file)
      const reads = yield* Ref.make(0)
      const counting = FileSystem.FileSystem.of({
        ...fs,
        readFile: (name) =>
          (name === file ? Ref.update(reads, (count) => count + 1) : Effect.void).pipe(
            Effect.andThen(fs.readFile(name))
          )
      })
      const context = yield* Effect.provideService(
        Layer.build(Fonts.layerWith({ wide: Option.some(file), korean: Option.none() })),
        FileSystem.FileSystem,
        counting
      )
      const provided = Context.get(context, Text.Fonts)
      assert.strictEqual(yield* Ref.get(reads), 0)
      const [first, second] = yield* Effect.all([
        provided.inline({ family: Fonts.wide, size: 12 }),
        provided.inline({ family: Fonts.wide, size: 20 })
      ])
      assert.match(first.src ?? "", /^data:font\/ttf;base64,AAEAAA/)
      assert.strictEqual(second.src, first.src)
      assert.strictEqual(yield* Ref.get(reads), 1)
      // No file was given for Korean, so whoever looks at the drawing has to have a face.
      assert.strictEqual((yield* provided.inline({ family: Fonts.korean, size: 12 })).src, undefined)
    })
  )

  fonts.effect("takes its own files from anywhere, each once, and draws the same with them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const read = yield* Ref.make<ReadonlyArray<string>>([])
      const held = Fonts.layerFrom((file) =>
        Ref.update(read, (files) => [...files, file]).pipe(
          Effect.andThen(fs.readFile(path.join(import.meta.dirname, "../../fonts", file)))
        )
      )
      const view = yield* note("a **bold** and an *italic* cat, `mono` \u{1f408} \u{732B}")
      const drawn = yield* Effect.provideContext(WorkflowImage.svg(view), yield* Layer.build(held))
      assert.strictEqual(drawn, yield* WorkflowImage.svg(view))
      const folder = yield* fs.readDirectory(path.join(import.meta.dirname, "../../fonts"))
      assert.deepStrictEqual(
        Array.sort(yield* Ref.get(read), Order.String),
        Array.sort(
          Array.filter(folder, (name) => String.endsWith(name, ".ttf")),
          Order.String
        )
      )
      const refused = Fonts.layerFrom(() => Effect.fail("offline"))
      assert.strictEqual(yield* Effect.flip(Effect.scoped(Layer.build(refused))), "offline")
    })
  )

  fonts.effect("refuses a file that is no font", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const file = path.join(import.meta.dirname, "Fonts.test.ts")
      const context = yield* Layer.build(Fonts.layerWith({ wide: Option.some(file), korean: Option.none() }))
      const error = yield* Effect.flip(Context.get(context, Text.Fonts).inline({ family: Fonts.wide, size: 12 }))
      assert.strictEqual(error.reason, `${file} is not a TrueType or OpenType font`)
    })
  )
})

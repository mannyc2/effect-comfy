/**
 * The typefaces the drawings are set in. Inter is the one ComfyUI's editor
 * uses; prompts are in DejaVu Sans Mono, where the editor takes the browser's
 * own monospace face, and emoji in Noto Emoji, which has one color. All three
 * come with this package, cut down to Latin, Greek, Cyrillic and common
 * symbols, so an image is the same on every machine.
 *
 * Chinese, Japanese and Korean faces are too large to bring along, and those of
 * all other scripts, such as Arabic and Hindi, too many. Name files for them with
 * `layerWith`, or let `systemFiles` find the system's for the first three.
 * Without one a PNG leaves such text blank, which `missing` tells; an SVG shows
 * it in a face of whoever looks at it.
 *
 * @since 0.0.5
 */
import type * as Scene from "@effect-diagram/scene/Scene"
import * as FontFiles from "@effect-diagram/text/FontFiles"
import * as Text from "@effect-diagram/text/Text"
import { Array, Cache, Effect, FileSystem, Layer, Option, Path, Predicate, Record, Struct } from "effect"
import { Base64 } from "effect/encoding"

/**
 * The family of everything but prompts.
 *
 * @since 0.0.5
 * @category families
 */
export const sans = "Inter"

/**
 * The family of prompts and code.
 *
 * @since 0.0.5
 * @category families
 */
export const mono = "DejaVu Sans Mono"

/**
 * The family of emoji.
 *
 * @since 0.0.5
 * @category families
 */
export const emoji = "Noto Emoji"

/**
 * The family of Chinese and Japanese text.
 *
 * @since 0.0.5
 * @category families
 */
export const wide = "Noto Sans CJK SC"

/**
 * The family of Korean text, which few faces for Chinese have.
 *
 * @since 0.0.5
 * @category families
 */
export const korean = "Noto Sans CJK KR"

/**
 * The family of text in any other script than Latin, Greek and Cyrillic, such
 * as Arabic, Hebrew, Thai and Hindi.
 *
 * @since 0.0.14
 * @category families
 */
export const other = "Noto Sans"

// The weights of Inter, upright or italic.
interface Cuts<A> {
  readonly regular: A
  readonly medium: A
  readonly bold: A
}

// As CSS picks one, which is what a PNG is drawn with, so that text has the
// width that it was measured with.
const ofWeight = <A>(cuts: Cuts<A>, weight = 400): A =>
  weight <= 400 ? cuts.regular : weight <= 500 ? cuts.medium : cuts.bold

/**
 * A file of a typeface that this package brings, by its name in the package's
 * `fonts` folder.
 *
 * @since 0.0.7
 * @category models
 */
export type BundledFile =
  | "inter-400.ttf"
  | "inter-500.ttf"
  | "inter-700.ttf"
  | "inter-400-italic.ttf"
  | "inter-700-italic.ttf"
  | "dejavu-sans-mono.ttf"
  | "noto-emoji.ttf"

// Each is a file of its own, which effect-diagram reads as a family.
const upright: Cuts<BundledFile> = { regular: "inter-400.ttf", medium: "inter-500.ttf", bold: "inter-700.ttf" }
const italic: Cuts<BundledFile> = {
  regular: "inter-400-italic.ttf",
  medium: "inter-400-italic.ttf",
  bold: "inter-700-italic.ttf"
}

const faceFiles: ReadonlyArray<readonly [family: string, file: BundledFile]> = [
  ...Array.map(
    Array.dedupe(Array.flatMap([upright, italic], (cuts) => Record.values(cuts))),
    (file) => [file, file] as const
  ),
  [mono, "dejavu-sans-mono.ttf"],
  [emoji, "noto-emoji.ttf"]
]

// The tables and data URLs of those families, with the bytes of each file from
// `read`.
const facesFrom = <E, R>(
  read: (file: BundledFile) => Effect.Effect<Uint8Array, E, R>
): Layer.Layer<Text.Fonts, E | Text.FontError, R> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const held = new Map<string, Uint8Array>(
        yield* Effect.forEach(faceFiles, ([, file]) => Effect.map(read(file), (bytes) => [file, bytes] as const), {
          concurrency: 7
        })
      )
      // effect-diagram reads fonts from a file system alone, so they are in one.
      const holding = FileSystem.layerNoop({
        readFile: (file) =>
          Option.match(Option.fromUndefinedOr(held.get(file)), {
            onNone: () => Effect.die(new Error(`${file} is not a file of this package`)),
            onSome: (bytes) => Effect.succeed(bytes)
          })
      })
      return Layer.provide(FontFiles.layer(Record.fromEntries(faceFiles)), holding)
    })
  )

// A file of this package, found from `src/draw/` as from `dist/draw/`.
const fromPackage = Effect.fnUntraced(
  function* (file: BundledFile) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFile(yield* path.fromFileUrl(new URL(`../../fonts/${file}`, import.meta.url)))
  },
  (read, file) => Effect.mapError(read, (error) => new Text.FontError({ family: file, reason: error.message }))
)

/**
 * TrueType or OpenType files, collections too, for the text that this package
 * brings no typeface for: `wide` for Chinese and Japanese, `korean` for Korean,
 * and `other` (since 0.0.14) for any script besides these, Latin, Greek and
 * Cyrillic. One file that has all of it can be all three.
 *
 * @since 0.0.5
 * @category models
 */
export interface Files {
  readonly wide: Option.Option<string>
  readonly korean: Option.Option<string>
  readonly other?: Option.Option<string> | undefined
}

const fileFor = (files: Files, name: keyof Files): Option.Option<string> =>
  Option.flatten(Option.fromUndefinedOr(files[name]))

/**
 * No files, so that a PNG leaves blank what the package has no typeface for.
 *
 * @since 0.0.5
 * @category files
 */
export const noFiles: Files = { wide: Option.none(), korean: Option.none() }

// Every character of a face for Chinese is as wide as it is tall, or half that if
// it is a halfwidth one. Korean faces make theirs from 0.86 to 0.94 of that. For
// the letters of other scripts it is a guess.
const even = (advance: number): Text.Table => ({
  unitsPerEm: 1000,
  ascent: 880,
  descent: -120,
  advance: (codePoint) => (codePoint >= 0xff61 && codePoint <= 0xffdc ? advance / 2 : advance),
  kern: () => 0
})

// How a TrueType or OpenType file starts, and a collection of them.
const signatures = ["\0\x01\0\0", "true", "OTTO", "ttcf"]

const isFont = (bytes: Uint8Array): boolean =>
  Array.contains(signatures, new TextDecoder("latin1").decode(bytes.subarray(0, 4)))

// A font under another family's name, with its file when that is known.
const inFamily = (font: Text.Font, family: string, src: string | undefined): Text.Font => ({
  family,
  size: font.size,
  weight: font.weight,
  style: font.style,
  lineHeight: font.lineHeight,
  src
})

// The font service: Inter with its weights, the other families as `faces` has
// them, and for text that none of these has the file that `sourceOf` gives.
const serviceOf = Effect.fnUntraced(function* (
  sourceOf: (family: string) => Effect.Effect<string | undefined, Text.FontError>
) {
  const faces = yield* Text.Fonts
  const inter = Effect.fnUntraced(function* (cuts: Cuts<string>) {
    const tables: Cuts<Text.Table> = yield* Effect.all({
      regular: faces.table({ family: cuts.regular, size: 1 }),
      medium: faces.table({ family: cuts.medium, size: 1 }),
      bold: faces.table({ family: cuts.bold, size: 1 })
    })
    const table: Text.Table = {
      ...tables.regular,
      advance: (codePoint, weight) => ofWeight(tables, weight).advance(codePoint, weight)
    }
    return table
  })
  const uprights = yield* inter(upright)
  const italics = yield* inter(italic)
  const fromFile = new Map([
    [wide, even(1000)],
    [korean, even(900)],
    [other, even(600)]
  ])
  return Text.Fonts.of({
    table: (font) =>
      font.family === sans
        ? Effect.succeed(font.style === "italic" ? italics : uprights)
        : Option.match(Option.fromUndefinedOr(fromFile.get(font.family)), {
            onNone: () => faces.table(font),
            onSome: (table) => Effect.succeed(table)
          }),
    inline: (font) =>
      font.family === sans
        ? Effect.map(
            faces.inline(inFamily(font, ofWeight(font.style === "italic" ? italic : upright, font.weight), undefined)),
            (face) => inFamily(font, sans, face.src)
          )
        : fromFile.has(font.family)
          ? Effect.map(sourceOf(font.family), (src) => inFamily(font, font.family, src))
          : faces.inline(font)
  })
})

/**
 * The typefaces as effect-diagram's font service, read from this package's
 * files, and from the ones given for text that these do not have.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWith = (given: Files): Layer.Layer<Text.Fonts, Text.FontError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Text.Fonts,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      // Read when a drawing first has such text, and once for all drawings.
      const sources = yield* Cache.make({
        capacity: 3,
        lookup: Effect.fnUntraced(function* (family: string) {
          const file = fileFor(given, family === korean ? "korean" : family === other ? "other" : "wide")
          if (Option.isNone(file)) {
            return undefined
          }
          const bytes = yield* Effect.mapError(
            fs.readFile(file.value),
            (error) => new Text.FontError({ family, reason: error.message })
          )
          return isFont(bytes)
            ? `data:font/ttf;base64,${Base64.encode(bytes)}`
            : yield* new Text.FontError({ family, reason: `${file.value} is not a TrueType or OpenType font` })
        })
      })
      return yield* serviceOf((family) => Cache.get(sources, family))
    })
  ).pipe(Layer.provide(facesFrom((file) => fromPackage(file))))

/**
 * The typefaces this package brings, with the bytes of each file from `read`.
 * It is for a host without a file system, such as a web page, which fetches them:
 * they are in this package as `effect-comfy/fonts/inter-400.ttf` and so on, 1.6 MB
 * in all. It needs all of them, and asks for each once.
 *
 * Text in Chinese, Japanese, Korean, Arabic and other scripts than Latin, Greek
 * and Cyrillic is in no typeface of this layer, so an SVG shows it in one that
 * the viewer has.
 *
 * **Example** (Drawing with fonts that are read some other way)
 *
 * ```ts import.meta.vitest
 * import { Effect, String } from "effect"
 * import { readFile } from "node:fs/promises"
 * import { Fonts, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 *
 * const fonts = Fonts.layerFrom((file) =>
 *   Effect.promise(() => readFile(new URL(import.meta.resolve(`effect-comfy/fonts/${file}`))))
 * )
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(Samples.txt2imgEditor, {})
 *   return yield* WorkflowImage.svg(view)
 * })
 * const svg = await Effect.runPromise(Effect.provide(drawn, fonts))
 *
 * String.includes(svg, "KSampler") // => true
 * ```
 *
 * @since 0.0.7
 * @category layers
 */
export const layerFrom = <E, R>(
  read: (file: BundledFile) => Effect.Effect<Uint8Array, E, R>
): Layer.Layer<Text.Fonts, E | Text.FontError, R> =>
  Layer.effect(
    Text.Fonts,
    serviceOf(() => Effect.undefined)
  ).pipe(Layer.provide(facesFrom((file) => read(file))))

/**
 * The typefaces this package brings, as effect-diagram's font service.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<Text.Fonts, Text.FontError, FileSystem.FileSystem | Path.Path> =
  // Pure, so that a bundler leaves these files out of a page that brings its own.
  /* @__PURE__ */ layerWith(noFiles)

// Where Linux distributions keep the faces that have all three.
const linuxFiles = [
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf"
]

const wideFiles = [
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "/System/Library/Fonts/STHeiti Light.ttc",
  ...linuxFiles,
  "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\simsun.ttc"
]

const koreanFiles = [
  "/System/Library/Fonts/AppleSDGothicNeo.ttc",
  ...linuxFiles,
  "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
  "C:\\Windows\\Fonts\\malgun.ttf"
]

/**
 * The files for Chinese, Japanese and Korean text that this machine has where
 * macOS, Linux distributions and Windows usually keep them. For `other` it has
 * none: which file has a script, only its name tells.
 *
 * @since 0.0.5
 * @category files
 */
export const systemFiles: Effect.Effect<Files, never, FileSystem.FileSystem> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const first = (candidates: ReadonlyArray<string>) =>
    Effect.findFirst(candidates, (file) => Effect.orElseSucceed(fs.exists(file), () => false))
  return { wide: yield* first(wideFiles), korean: yield* first(koreanFiles) }
})

/**
 * Which files a scene needs that are not among those given: a PNG of it leaves
 * that text blank.
 *
 * **Example** (Asking which typefaces a drawing lacks)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { Fonts, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 *
 * const note = { nodes: [{ id: 1, type: "Note", widgets_values: ["\u{5b57}"] }], links: [] }
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(note, {})
 *   return yield* WorkflowImage.scene(view)
 * })
 * const scene = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * Fonts.missing(scene, Fonts.noFiles) // => ["wide"]
 * ```
 *
 * @since 0.0.5
 * @category files
 */
export const missing = (scene: Scene.Scene, given: Files): ReadonlyArray<keyof Files> => {
  const families = Array.flatMap(scene.marks, (mark) => (Predicate.isTagged(mark, "Text") ? [mark.font.family] : []))
  const familyOf = { wide, korean, other }
  return Array.filter(
    Struct.keys(familyOf),
    (name) => Option.isNone(fileFor(given, name)) && Array.contains(families, familyOf[name])
  )
}

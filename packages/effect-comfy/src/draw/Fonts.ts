/**
 * The typefaces the drawings are set in. Inter is the one ComfyUI's editor
 * uses; prompts are in DejaVu Sans Mono, where the editor takes the browser's
 * own monospace face, and emoji in Noto Emoji, which has one color. All three
 * come with this package, cut down to Latin, Greek, Cyrillic and common
 * symbols, so an image is the same on every machine.
 *
 * Chinese, Japanese and Korean faces are too large to bring along. Name files
 * for them with `layerWith`, or let `systemFiles` find those the system has.
 * Without one a PNG leaves such text blank, which `missing` tells; an SVG shows
 * it in a face of whoever looks at it.
 *
 * @since 0.0.5
 */
import type * as Scene from "@effect-diagram/scene/Scene"
import * as FontFiles from "@effect-diagram/text/FontFiles"
import * as Text from "@effect-diagram/text/Text"
import { Array, Cache, Effect, FileSystem, Layer, Option, Path, Predicate, Record } from "effect"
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

// Each is a file of its own, which effect-diagram reads as a family.
const upright: Cuts<string> = { regular: "inter-400", medium: "inter-500", bold: "inter-700" }
const italic: Cuts<string> = {
  regular: "inter-400-italic",
  medium: "inter-400-italic",
  bold: "inter-700-italic"
}

// A typeface this package brings, found from `src/draw/` as from `dist/draw/`.
const bundled = (name: string): Effect.Effect<string, Text.FontError, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* path.fromFileUrl(new URL(`../../fonts/${name}.ttf`, import.meta.url))
  }).pipe(Effect.mapError((error) => new Text.FontError({ family: name, reason: error.message })))

const files: Effect.Effect<Readonly<Record<string, string>>, Text.FontError, Path.Path> = Effect.gen(function* () {
  const names = Array.dedupe(Array.flatMap([upright, italic], (cuts) => Record.values(cuts)))
  const inter = yield* Effect.forEach(names, (name) => Effect.map(bundled(name), (path) => [name, path] as const))
  return {
    ...Record.fromEntries(inter),
    [mono]: yield* bundled("dejavu-sans-mono"),
    [emoji]: yield* bundled("noto-emoji")
  }
})

/**
 * TrueType or OpenType files, collections too, for the text that this package
 * brings no typeface for: `wide` for Chinese and Japanese, `korean` for Korean.
 * One file that has all of it can be both.
 *
 * @since 0.0.5
 * @category models
 */
export interface Files {
  readonly wide: Option.Option<string>
  readonly korean: Option.Option<string>
}

/**
 * No files, so that a PNG leaves Chinese, Japanese and Korean text blank.
 *
 * @since 0.0.5
 * @category files
 */
export const noFiles: Files = { wide: Option.none(), korean: Option.none() }

// Every character of a face for Chinese is as wide as it is tall. Korean faces
// make theirs from 0.86 to 0.94 of that.
const even = (advance: number): Text.Table => ({
  unitsPerEm: 1000,
  ascent: 880,
  descent: -120,
  advance: () => advance,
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

/**
 * The typefaces as effect-diagram's font service, read from this package's
 * files, and from the ones given for Chinese, Japanese and Korean text.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWith = (given: Files): Layer.Layer<Text.Fonts, Text.FontError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Text.Fonts,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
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
      const large = new Map([
        [wide, { table: even(1000), file: given.wide }],
        [korean, { table: even(900), file: given.korean }]
      ])
      const ofFile = (family: string) => Option.fromUndefinedOr(large.get(family))
      // Read when a drawing first has such text, and once for all drawings.
      const sources = yield* Cache.make({
        capacity: large.size,
        lookup: Effect.fnUntraced(function* (family: string) {
          const file = Option.flatMap(ofFile(family), (face) => face.file)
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
      return Text.Fonts.of({
        table: (font) =>
          font.family === sans
            ? Effect.succeed(font.style === "italic" ? italics : uprights)
            : Option.match(ofFile(font.family), {
                onNone: () => faces.table(font),
                onSome: ({ table }) => Effect.succeed(table)
              }),
        inline: (font) =>
          font.family === sans
            ? Effect.map(
                faces.inline(
                  inFamily(font, ofWeight(font.style === "italic" ? italic : upright, font.weight), undefined)
                ),
                (face) => inFamily(font, sans, face.src)
              )
            : large.has(font.family)
              ? Effect.map(Cache.get(sources, font.family), (src) => inFamily(font, font.family, src))
              : faces.inline(font)
      })
    })
  ).pipe(Layer.provide(Layer.unwrap(Effect.map(files, (paths) => FontFiles.layer(paths)))))

/**
 * The typefaces this package brings, as effect-diagram's font service.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<Text.Fonts, Text.FontError, FileSystem.FileSystem | Path.Path> = layerWith(noFiles)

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
 * macOS, Linux distributions and Windows usually keep them.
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
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const note = { nodes: [{ id: 1, type: "Note", widgets_values: ["\u{5b57}"] }], links: [] }
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(note), {})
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
  const needed: ReadonlyArray<keyof Files> = ["wide", "korean"]
  return Array.filter(
    needed,
    (name) => Option.isNone(given[name]) && Array.contains(families, name === "wide" ? wide : korean)
  )
}

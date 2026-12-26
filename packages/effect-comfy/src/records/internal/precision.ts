/**
 * How much of a model is kept, and which of two is the smaller one, going by what
 * their files are called.
 */
import { Array, Option, Record, String } from "effect"
import { modelName } from "../../internal/modelFiles.ts"
import { isHidden } from "../RunRecord.ts"

/** How much is kept of each number in a model. */
export interface Kept {
  readonly bits: number
  /**
   * What comes on top of the bits, such as `q_k_m` or `scaled`: a model takes a little
   * more with it than with as many bits alone.
   */
  readonly extra: string
  /** Whether a name says so. Otherwise it is what most files keep. */
  readonly isTold: boolean
}

const usual: Kept = { bits: 16, extra: "", isTold: false }

// How people write it: `svdq-int4_r32`, `fp8_e4m3fn_scaled`, `nvfp4_awq` and `bnb-nf4`, `Q4_K_S`, `int8_convrot`
// and `F16`, `w6a8`, `4bit`. Each has something in front, which a text that says nothing else gets as well.
const marks: ReadonlyArray<RegExp> = [
  /[-_. ]svdq-(?:fp|int)(?<bits>4)(?<extra>_r\d+)?/i,
  /[-_. ]?(?:bnb[-_])?(?<kind>mx|nv)?(?:bf|fp|nf)(?<bits>4|6|8|16|32)(?<extra>(?:[-_. ]?(?:awq|e\dm\d(?:fn)?|fast|kj|mixed|scaled))*)/i,
  /[-_. ](?<kind>i?q)(?<bits>[2-8])(?<extra>(?:_(?:[klms]|xx?s|\d))*)(?![a-z\d])/i,
  /[-_. ](?:f|int)(?<bits>4|8|16|32)(?<extra>[-_]convrot)?(?![a-z\d])/i,
  /[-_. ]w(?<bits>4|6|8)(?<extra>a\d+)(?![a-z\d])/i,
  /[-_. ](?<bits>4|8|16|32)[-_ ]?bit/i
]

interface Read {
  readonly kept: Kept
  /** The text without what says so. */
  readonly rest: string
}

const read = (text: string): Option.Option<Read> => {
  const its = `_${text}`
  return Array.head(
    Array.getSomes(
      Array.map(marks, (mark) =>
        Option.map(String.match(its, mark), ({ 0: all, groups }) => {
          const { bits, extra = "", kind = "" } = groups ?? {}
          // How the bits are used, or who made the file, makes it no larger.
          const more = String.replaceAll(extra, /[-_. ]?(?:e\dm\d(?:fn)?|fast|kj)/gi, "")
          const words = Array.filter([kind, ...String.split(more, /[-_. ]/)], (word) => String.isNonEmpty(word))
          return {
            kept: { bits: Number(bits), extra: String.toLowerCase(Array.join(words, "_")), isTold: true },
            rest: String.replace(its, all, "")
          }
        })
      )
    )
  )
}

/** Whether an option of a loader is about how much of a model it keeps, such as `weight_dtype`. */
export const isAboutKept = (input: string): boolean => /dtype|precision|quant/.test(input)

/** What a text says is kept, such as the option `fp8_e4m3fn`. */
export const keptAs = (text: string): Option.Option<Kept> =>
  isHidden(text) ? Option.none() : Option.map(read(text), ({ kept }) => kept)

const bareOf = (text: string): string => Option.match(read(text), { onNone: () => text, onSome: ({ rest }) => rest })

// From the least to the most of a kind: `Q5_0` and `Q5_1`, `Q4_K_S` and `Q4_K_M`.
const grades: Record.ReadonlyRecord<string, number> = { "0": 0, "1": 1, xxs: 2, xs: 3, s: 4, m: 5, l: 6 }

const gradeOf = (extra: string) =>
  Option.flatMap(String.match(extra, /^(.*)_([^_]+)$/), ([, kind, grade = ""]) =>
    Option.map(Record.get(grades, grade), (rank) => ({ kind, rank }))
  )

const isLowerGrade = (own: string, other: string): boolean =>
  Option.getOrElse(
    Option.zipWith(
      gradeOf(own),
      gradeOf(other),
      (mine, theirs) => mine.kind === theirs.kind && mine.rank < theirs.rank
    ),
    () => false
  )

/** Whether surely no more is kept than of the same model in another way. */
export const isNoMore = (own: Kept, other: Kept): boolean =>
  own.bits < other.bits ||
  (own.bits === other.bits && (own.extra === "" || own.extra === other.extra || isLowerGrade(own.extra, other.extra)))

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

// `model-00001-of-00002`, `diffusion_pytorch_model` and the like say nothing. The folder does.
const isNameless = (name: string): boolean =>
  Array.every(String.split(String.replace(name, /^[-_. ]+/, ""), /[-_. ]+/), (word) =>
    /^(?:\d*|adapter|checkpoint|clip|consolidated|controlnet|diffusion|encoder|last|model|of|open|pytorch|text|transformer|unet|vae|weights)$/i.test(
      word
    )
  )

interface Named {
  readonly name: string
  readonly kept: Kept
  /** How many billions of numbers it has, as `14B` says. */
  readonly billions: number | undefined
  /** Whether it is made to be smaller than another. */
  readonly isSmall: boolean
}

const billionsOf = (text: string): Option.Option<number> =>
  Option.map(String.match(`_${text}`, /[-_. ]a?(\d+(?:\.\d+)?)b(?![a-z\d])/i), ([, count = ""]) =>
    // `06b` is 0.6.
    Number(String.replace(count, /^0(?=\d)/, "0."))
  )

const readFile = (file: string): Named => {
  const own = modelName(file)
  // The nearest first.
  const folders = Array.reverse(Array.dropRight(String.split(file, /[\\/]/), 1))
  const texts = [own, ...folders]
  const bare = bareOf(own)
  const full = isNameless(bare)
    ? Array.join(
        Array.map(texts, (text) => bareOf(text)),
        " "
      )
    : bare
  return {
    name: String.toLowerCase(String.replaceAll(full, /[-_. ]+/g, "")),
    kept: Option.getOrElse(Option.firstSomeOf(Array.map(texts, (text) => keptAs(text))), () => usual),
    billions: Option.getOrUndefined(Option.firstSomeOf(Array.map(texts, (text) => billionsOf(text)))),
    isSmall: /[-_. ](?:lite|mini|pruned|small|tiny)(?![a-z\d])/i.test(`_${full}`)
  }
}

/** What a file keeps, when nothing else is said about it. */
export const keptIn = (file: string | undefined): Kept => (file === undefined ? usual : readFile(file).kept)

/** Whether two files are the same model, though one of them can keep less of it. */
export const isSameModel = (file: string, other: string): boolean => {
  const [mine, theirs] = [readFile(file), readFile(other)]
  return mine.name === theirs.name && mine.billions === theirs.billions
}

/** A model file, and how much of it is kept. */
export interface Weight {
  readonly file: string
  readonly kept: Kept
}

/** Whether the names of two models say that one is smaller than the other. */
export const isSmallerByName = (own: Weight, other: Weight): boolean => {
  const [mine, theirs] = [readFile(own.file), readFile(other.file)]
  return (
    (mine.isSmall && !theirs.isSmall) ||
    (mine.billions !== undefined && theirs.billions !== undefined
      ? mine.billions * own.kept.bits < theirs.billions * other.kept.bits
      : own.kept.isTold && other.kept.isTold && own.kept.bits < other.kept.bits)
  )
}

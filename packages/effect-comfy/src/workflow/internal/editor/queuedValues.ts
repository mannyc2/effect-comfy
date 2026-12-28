/** What the editor makes of a widget's value when it queues a workflow. */
import { Array, Equal, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as NodeSpec from "../../NodeSpec.ts"

// A list would read as a link; ComfyUI unwraps `__value__`.
export const wrapList = (value: unknown): unknown => (Array.isArray(value) ? { __value__: value } : value)

const decodeWrapped = Schema.decodeUnknownOption(Schema.Struct({ __value__: Schema.Array(Schema.Unknown) }))

// The list a prompt holds as `{ "__value__": [...] }`, as a widget holds it.
// An object with other keys as well is no wrapped list, and is held as it is.
export const unwrapList = (value: unknown): unknown =>
  Predicate.isObject(value) && Record.size(value) === 1
    ? Option.match(decodeWrapped(value), { onNone: () => value, onSome: ({ __value__: list }) => list })
    : value

const decodeCurve = Schema.decodeUnknownOption(
  Schema.Struct({ __type__: Schema.Literal("CURVE"), __value__: Schema.Unknown })
)

// The curve a prompt holds as `{ "__type__": "CURVE", "__value__": {...} }`,
// as a widget holds it. The editor wraps a curve again when it queues, and
// ComfyUI unwraps `__value__` once.
export const unwrapCurve = (value: unknown): unknown =>
  Option.match(decodeCurve(value), { onNone: () => value, onSome: ({ __value__: curve }) => curve })

const comments = /\/\*[\s\S]*?\*\/|\/\/.*/g

const escapes = /\\([{}|])/g

// Expands every `{...}` in `text` (already without comments), then unescapes
// `\{`, `\}` and `\|`. Each chosen option goes through this again, so an
// escape inside `{...}` loses a backslash once per level, as in the editor,
// which calls `processDynamicPrompt` on the option it picks.
const expandPrompt = (text: string): Option.Option<string> => {
  const chars = String.split(text, "")
  let at = 0
  // The next character; past the end, the editor reads "undefined", as it
  // does for the character after a backslash at the end.
  const next = (): string => Option.getOrElse(Array.get(chars, at++), () => "undefined")
  // The text of a `{...}`, read from after its `{`.
  const block = (): Option.Option<string> => {
    const options: Array<string> = []
    let option = ""
    let depth = 0
    while (at < chars.length) {
      const char = next()
      if (char === "\\") {
        option += `\\${next()}`
        continue
      }
      if (char === "}" && depth === 0) {
        break
      }
      if (char === "|" && depth === 0) {
        options.push(option)
        option = ""
        continue
      }
      if (char === "{") {
        depth++
      } else if (char === "}") {
        depth--
      }
      option += char
    }
    // The editor picks an option at random, so the text is known only when
    // every option gives the same one.
    return Option.flatMap(
      Option.all(Array.map(Array.append(options, option), (each) => expandPrompt(each))),
      (texts) => {
        const distinct = Array.dedupe(texts)
        return distinct.length === 1 ? Array.head(distinct) : Option.none()
      }
    )
  }
  let result = ""
  while (at < chars.length) {
    const char = next()
    if (char === "{") {
      const chosen = block()
      if (Option.isNone(chosen)) {
        return chosen
      }
      result += chosen.value
    } else {
      result += char === "\\" ? `\\${next()}` : char
    }
  }
  return Option.some(String.replace(result, escapes, "$1"))
}

// The text the editor sends for a dynamic prompt (`processDynamicPrompt` in
// ComfyUI_frontend 1.59.6): without its comments, each `{...}` replaced by its
// option, and `\{`, `\}` and `\|` unescaped at each level. None when the
// options of a `{a|b}` give different texts, as the editor picks one of them
// at random.
const dynamicPrompt = (input: string): Option.Option<string> => expandPrompt(String.replace(input, comments, ""))

const promptSyntax: ReadonlyArray<string> = ["{", "}", "|"]

// The dynamic prompt the editor sends as `text`, the reverse of
// `dynamicPrompt`: `{`, `}` and `|` escaped, and each `/` written as the
// one-option choice `{/}` (`{\/}` after a backslash), so that no `//` or `/*`
// starts a comment. The editor keeps a backslash with the character after it,
// then unescapes `\{`, `\}` and `\|`: it sends `\}` for `\\}`, and `\|` for
// `\\|`, but `\\{` starts a choice, so it can send no backslash before a `{`,
// nor one at the end: none for such a text.
const escapePrompt = (text: string): Option.Option<string> => {
  const chars = String.split(text, "")
  let escaped = ""
  let at = 0
  while (at < chars.length) {
    const char = Option.getOrElse(Array.get(chars, at), () => "")
    if (char === "\\") {
      const next = Array.get(chars, at + 1)
      if (Option.isNone(next) || next.value === "{") {
        return Option.none()
      }
      escaped +=
        next.value === "/"
          ? "{\\/}"
          : Array.contains(promptSyntax, next.value)
            ? `\\\\${next.value}`
            : `\\${next.value}`
      at += 2
    } else {
      escaped += Array.contains(promptSyntax, char) ? `\\${char}` : char === "/" ? "{/}" : char
      at++
    }
  }
  return Option.some(escaped)
}

// The classes whose `filename_prefix` the editor fills patterns in when it
// queues (`saveImageExtraOutput.ts`).
const fillsPrefix: ReadonlyArray<string> = [
  "SaveImage",
  "SaveImageAdvanced",
  "SaveSVGNode",
  "SaveVideo",
  "SaveAnimatedWEBP",
  "SaveWEBM",
  "SaveAudio",
  "SaveAudioMP3",
  "SaveAudioOpus",
  "SaveAudioAdvanced",
  "SaveGLB",
  "Save3DAdvanced",
  "SaveGaussianSplat",
  "SavePointCloud",
  "SaveAnimatedPNG",
  "CLIPSave",
  "VAESave",
  "ModelSave",
  "LoraSave",
  "SaveLatent"
]

const patterns = /%([^%]+)%/g

// A pattern of this text that the editor fills in when it queues, in a save
// class's prefix and where a PrimitiveNode says so (`applyTextReplacements`):
// `%date:…%` takes the time, and `%Node.widget%` the value of a widget of the
// node of that title or search-and-replace name. It leaves any other, such as
// `%year%` or `%width%`, for ComfyUI to fill in. Whether a node goes by the name
// is not checked, since the editor gives nodes titles that the workflow does not
// save.
export const filledPattern = (saved: string): Option.Option<string> =>
  Array.findFirst(Array.fromIterable(String.matchAll(saved, patterns)), ([, text = ""]) => {
    if (String.startsWith(text, "date:")) {
      return Option.some("%date:…%")
    }
    return String.split(text, ".").length === 2 ? Option.some("%Node.widget%") : Option.none()
  })

// What the editor sends for a value of input `slot` of a node of class
// `classType`, which it rewrites for some inputs when it queues, or why only
// the editor can make it.
export const queued = (classType: string, slot: NodeSpec.InputSlot, value: unknown): Result.Result<unknown, string> => {
  if (!Predicate.isString(value)) {
    return Result.succeed(value)
  }
  if (NodeSpec.InputSpec.guards.String(slot.spec) && slot.spec.dynamicPrompts) {
    return Result.fromOption(
      dynamicPrompt(value),
      () => "the editor picks one option of each {a|b} at random here when it queues; write the text it should send"
    )
  }
  if (slot.name === "filename_prefix" && Array.contains(fillsPrefix, classType)) {
    return Option.match(filledPattern(value), {
      onNone: () => Result.succeed(value),
      onSome: (pattern) =>
        Result.fail(`the editor fills in ${pattern} patterns here when it queues; write the prefix it should send`)
    })
  }
  return Result.succeed(value)
}

// The value the widget of input `slot` holds for the editor to send `value`
// (as a prompt holds it, a list wrapped), the reverse of `queued`: a list
// unwrapped, and a dynamic prompt escaped. Or why the editor cannot send it.
export const holdingFor = (
  classType: string,
  slot: NodeSpec.InputSlot,
  value: unknown
): Result.Result<unknown, string> => {
  const unwrapped = unwrapList(value)
  const saved =
    Predicate.isString(unwrapped) && NodeSpec.InputSpec.guards.String(slot.spec) && slot.spec.dynamicPrompts
      ? Result.fromOption(
          escapePrompt(unwrapped),
          () =>
            "the editor rewrites dynamic prompts when it queues, and cannot send a backslash before {, nor one at the end"
        )
      : Result.succeed(unwrapped)
  return Result.flatMap(saved, (holds) =>
    Result.flatMap(queued(classType, slot, holds), (sent) =>
      Equal.equals(wrapList(sent), value)
        ? Result.succeed(holds)
        : Result.fail("the editor would send something else for any value its widget can hold")
    )
  )
}

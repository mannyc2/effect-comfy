/**
 * What `bun run fixtures:update --check` compares: the recording just made
 * against the files its version's folder held before the run (in CI's fresh
 * checkout, the committed recording), so a change in what ComfyUI sends
 * cannot go unnoticed.
 *
 * Every file is compared byte for byte, except a scenario's transcript. How
 * many progress and status messages a prompt gets, and in what order, depends
 * on timing, so its `frames` are compared by their signature (each message
 * type with its keys) and the rest of it exactly: the prompts it queued, the
 * requests it made and ComfyUI's answers.
 */
import {
  Array,
  Bytes,
  Console,
  Effect,
  Equal,
  FileSystem,
  HashMap,
  Option,
  Order,
  Path,
  Record,
  Schema,
  String
} from "effect"
import { signature, Transcript } from "../../packages/effect-comfy/test/recorded/Recording.ts"

/** The recording differs from the one it replaced. */
export class RecordingChanged extends Schema.TaggedError<RecordingChanged, { readonly brand: unique symbol }>()(
  "RecordingChanged",
  {
    /** Each file that changed, and how (`http.json: other bytes`). */
    changes: Schema.Array(Schema.String)
  }
) {
  override get message() {
    return `${this.changes.length} ${this.changes.length === 1 ? "file" : "files"} changed`
  }
}

const decodeTranscript = Schema.decodeEffect(Schema.fromJsonString(Transcript))

/** The files under `dir`, by their path in it, with their contents. */
export const filesIn = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (!(yield* fs.exists(dir))) {
    return HashMap.empty<string, Uint8Array>()
  }
  const names = yield* fs.readDirectory(dir, { recursive: true })
  const files = yield* Effect.filter(names, (name) =>
    Effect.map(fs.stat(path.join(dir, name)), (info) => info.type === "File")
  )
  return HashMap.fromIterable(
    yield* Effect.forEach(files, (name) =>
      Effect.map(fs.readFile(path.join(dir, name)), (bytes) => [name, bytes] as const)
    )
  )
})

// A transcript as it is compared: its messages by their signature.
const comparable = (transcript: Transcript) => ({ ...transcript, frames: signature(transcript.frames) })

/** The keys of a transcript whose values differ from the one it replaced. */
export const transcriptChanges = (before: Transcript, after: Transcript): ReadonlyArray<string> => {
  const [old, recorded] = [comparable(before), comparable(after)]
  const keys = Array.dedupe([...Record.keys(old), ...Record.keys(recorded)])
  return Array.filter(keys, (key) => !Equal.equals(Record.get(old, key), Record.get(recorded, key)))
}

// How one file of the new recording differs from the one it replaced.
const fileChange = Effect.fnUntraced(function* (
  name: string,
  before: Option.Option<Uint8Array>,
  after: Option.Option<Uint8Array>
) {
  if (Option.isNone(before)) {
    return Option.some(`${name}: new`)
  }
  if (Option.isNone(after)) {
    return Option.some(`${name}: no longer recorded`)
  }
  if (!String.startsWith("transcripts/")(name)) {
    return Bytes.Equivalence(before.value, after.value) ? Option.none() : Option.some(`${name}: other bytes`)
  }
  const text = new TextDecoder()
  const [old, recorded] = yield* Effect.all([
    decodeTranscript(text.decode(before.value)),
    decodeTranscript(text.decode(after.value))
  ])
  return Array.match(transcriptChanges(old, recorded), {
    onEmpty: () => Option.none(),
    onNonEmpty: (keys) => Option.some(`${name}: other ${Array.join(keys, ", ")}`)
  })
})

/** Each file that differs between two recordings, as `<file>: <how>`, by path. */
export const changes = Effect.fnUntraced(function* (
  before: HashMap.HashMap<string, Uint8Array>,
  after: HashMap.HashMap<string, Uint8Array>
) {
  const names = Array.sort(Array.dedupe([...HashMap.keys(before), ...HashMap.keys(after)]), Order.String)
  return Array.getSomes(
    yield* Effect.forEach(names, (name) => fileChange(name, HashMap.get(before, name), HashMap.get(after, name)))
  )
})

/**
 * Fails when the recording at `dir` differs from `before`, the files it had
 * when the run started.
 */
export const compare = Effect.fnUntraced(function* (dir: string, before: HashMap.HashMap<string, Uint8Array>) {
  const changed = yield* changes(before, yield* filesIn(dir))
  if (Array.isReadonlyArrayNonEmpty(changed)) {
    yield* Console.error(`The recording differs from the one it replaced:\n${Array.join(changed, "\n")}`)
    return yield* new RecordingChanged({ changes: changed })
  }
  return yield* Console.log("The recording matches the one it replaced.")
})

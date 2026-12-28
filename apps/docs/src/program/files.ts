/** The files of a program that runs in the page. They are in memory, and whoever runs it hears of each that it writes. */
import {
  Array,
  Bytes,
  ByteSize,
  Context,
  Effect,
  FileSystem,
  HashMap,
  Layer,
  Option,
  Path,
  PlatformError,
  Ref,
  Sink,
  Stream,
  String
} from "effect"
import { readTextMark } from "./forPage.ts"

/** A file as the program wrote it, and the line that did, if it is one that is shown. */
export interface Written {
  readonly path: string
  readonly bytes: Uint8Array
  readonly line: number | undefined
}

export class Disk extends Context.Service<
  Disk,
  {
    /** What is on it. A program that is started again finds what it wrote before. */
    readonly files: Ref.Ref<HashMap.HashMap<string, Uint8Array>>
    readonly onWrite: (written: Written) => Effect.Effect<void>
  }
>()("docs/program/Disk") {}

const missing = (method: string, pathOrDescriptor: string) =>
  PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method, pathOrDescriptor })

/** As much as the real one gives at a time. */
const chunk = 64 * 1024
const chunksOf = (bytes: Uint8Array): ReadonlyArray<Uint8Array> =>
  Array.makeBy(Math.ceil(bytes.length / chunk), (index) => bytes.subarray(index * chunk, (index + 1) * chunk))

const layerMemory = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const { files, onWrite } = yield* Disk
    const path = yield* Path.Path
    const at = (name: string) => path.normalize(name)
    const read = (method: string, name: string) =>
      Effect.flatMap(Ref.get(files), (all) =>
        Effect.fromOption(HashMap.get(all, at(name)), () => missing(method, name))
      )
    const write = (marked: string, bytes: Uint8Array) => {
      const [line, name] = readTextMark(marked)
      return Ref.update(files, (all) => HashMap.set(all, at(name), bytes)).pipe(
        Effect.andThen(onWrite({ path: at(name), bytes, line }))
      )
    }
    const made = FileSystem.make({
      ...FileSystem.makeNoop({}),
      access: (name) => Effect.asVoid(read("access", name)),
      makeDirectory: () => Effect.void,
      readDirectory: (name) =>
        Effect.map(Ref.get(files), (all) => {
          const folder = at(name) === "." ? "" : `${at(name)}/`
          const inside = Array.filter(Array.fromIterable(HashMap.keys(all)), (each) => String.startsWith(each, folder))
          return Array.dedupe(
            Array.map(inside, (each) =>
              Option.getOrElse(Array.head(String.split(String.slice(each, folder.length), "/")), () => each)
            )
          )
        }),
      readFile: (name) => read("readFile", name),
      remove: (name) => Ref.update(files, (all) => HashMap.remove(all, at(name))),
      stat: (name) =>
        Effect.map(read("stat", name), (bytes) => ({
          type: "File" as const,
          mtime: Option.none(),
          atime: Option.none(),
          birthtime: Option.none(),
          dev: 0n,
          ino: Option.none(),
          mode: 0,
          nlink: Option.none(),
          uid: Option.none(),
          gid: Option.none(),
          rdev: Option.none(),
          size: ByteSize.fromInputUnsafe(bytes.length),
          blksize: Option.none(),
          blocks: Option.none()
        })),
      writeFile: (name, bytes) => write(name, bytes)
    })
    return FileSystem.FileSystem.of({
      ...made,
      stream: (name) => Stream.unwrap(Effect.map(read("open", name), (bytes) => Stream.fromIterable(chunksOf(bytes)))),
      sink: (name) => Sink.mapEffect(Sink.collect<Uint8Array>(), (chunks) => write(name, Bytes.concat(chunks)))
    })
  })
)

/** What `NodeServices.layer` gives of this. */
export const layerFiles = Layer.provideMerge(layerMemory, Path.layer)

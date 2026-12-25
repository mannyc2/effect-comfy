/**
 * What a command prints, for the guides: it runs in a folder of its own, with
 * the library's own `comfy` and a ComfyUI that is there for it. A line that
 * starts with `$ ` is a command to run and to show. One with `$$ ` only gets
 * things ready, and one with `$? ` is for the reader to run, and only shown.
 * `$< nodes.ts /from/,/to/` opens a file, at the lines that `sed` finds so. It
 * can have several of these.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import {
  Array,
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  pipe,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import { Digest } from "effect/crypto"
import { FetchHttpClient, HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Line } from "../../src/data/Doc.ts"
import { shellLines } from "../../src/engine/shell.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { Turn } from "../../src/guides/Guide.ts"
import * as Comfy from "../../src/program/comfy.ts"
import { plain } from "../../src/program/plain.ts"

/** A command that the site was to show, and that failed. */
export class WrongCommand extends Schema.TaggedError<WrongCommand, { readonly brand: unique symbol }>()(
  "WrongCommand",
  {
    guide: Schema.String,
    command: Schema.String,
    output: Schema.String
  }
) {
  override get message() {
    return `guides/${this.guide}.md: ${this.command}\n${this.output}`
  }
}

export class Sessions extends Context.Service<
  Sessions,
  { readonly run: (guide: string, text: string) => Effect.Effect<ReadonlyArray<Turn>, WrongCommand> }
>()("docs/guides/Sessions") {}

export interface Asked {
  readonly mark: "$" | "$$" | "$?" | "$<"
  readonly text: string
  /** It goes on while the ones after it run. */
  readonly isBeside: boolean
}
const isMark = Schema.is(Schema.Literals(["$", "$$", "$?", "$<"]))

export const askedIn = (text: string): ReadonlyArray<Asked> =>
  Array.getSomes(
    Array.map(String.split(text, "\n"), (line) =>
      Option.flatMap(String.match(line, /^(\$[$?<]?) (.*?)( &)?$/), ([, mark, command = "", beside]) =>
        isMark(mark) ? Option.some({ mark, text: command, isBeside: beside !== undefined }) : Option.none()
      )
    )
  )

const usual = "127.0.0.1:8188"

const asIs = (output: string): ReadonlyArray<Line> =>
  output === "" ? [] : Array.map(String.split(output, "\n"), (line) => [{ text: line }])

/** What a command printed: a file is code, as anywhere on the site, and so is what `comfy` writes in TypeScript. */
const linesFor = (command: string, output: string): ReadonlyArray<Line> =>
  /^(?:cat .*\.(?:ts|json)|comfy to-ts .*)$/.test(command) ? linesOf(output, []) : asIs(output)

/** Lines cut out of a block, without the space that all of them begin with. */
export const outOfBlock = (text: string): string => {
  const lines = String.split(text, "\n")
  const before = Array.map(
    Array.filter(lines, (line) => String.isNonEmpty(line)),
    (line) => line.length - String.trimStart(line).length
  )
  const shared = Array.reduce(before, Infinity, (least, each) => Math.min(least, each))
  return Array.join(
    Array.map(lines, (line) => String.slice(line, shared)),
    "\n"
  )
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const { digestHex } = yield* Digest.Digest
  const repo = path.resolve("../..")
  const folder = path.resolve(".generated/sessions")
  const kept = `${folder}/kept`
  yield* fs.makeDirectory(kept, { recursive: true })

  // `comfy` as the library has it here, not as someone may have installed it.
  yield* fs.makeDirectory(`${folder}/bin`, { recursive: true })
  yield* fs.writeFileString(
    `${folder}/bin/comfy`,
    `#!/bin/sh\nexec bun --conditions=@effect-comfy/source ${repo}/apps/cli/src/main.ts "$@"\n`
  )
  yield* fs.chmod(`${folder}/bin/comfy`, 0o755)

  const listening = yield* Layer.build(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }))
  const { address } = Context.get(listening, HttpServer.HttpServer)
  const host = `127.0.0.1:${NetAddress.isInetAddress(address) ? address.port : 0}`
  yield* Layer.build(
    Comfy.layerAt(new URL(`http://${host}`)).pipe(
      Layer.provide(Layer.succeedContext(listening)),
      Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]),
      Layer.provide(
        Layer.succeed(Comfy.Shelf, {
          bytes: (place) =>
            fs.readFile(`.generated/public${place}`).pipe(
              Effect.catch(() => fs.readFile(`public${place}`)),
              Effect.orDie
            )
        })
      )
    )
  )

  // The commands say what the library and the tool do now.
  const sources = yield* Effect.forEach(["apps/cli/src", "packages/effect-comfy/src"], (place) =>
    Effect.flatMap(fs.readDirectory(`${repo}/${place}`, { recursive: true }), (names) =>
      Effect.forEach(
        Array.filter(names, (name) => String.endsWith(name, ".ts")),
        (name) => fs.readFileString(`${repo}/${place}/${name}`),
        { concurrency: 16 }
      )
    )
  )
  const version = yield* digestHex(Digest.sha256, new TextEncoder().encode(Array.join(Array.flatten(sources), "\n")))
  const tools = yield* Config.String("PATH")

  const perform = Effect.fnUntraced(function* (guide: string, text: string, place: string) {
    yield* fs.remove(place, { recursive: true, force: true })
    yield* fs.makeDirectory(place, { recursive: true })
    const start = (command: string) =>
      ChildProcess.make("sh", ["-c", `{ ${command}; } 2>&1`], {
        cwd: place,
        extendEnv: true,
        env: {
          PATH: `${folder}/bin:${tools}`,
          COMFYUI_URL: `http://${host}`,
          COMFY_HOST_TOKEN: "a-long-secret",
          SITE: path.resolve("."),
          NO_COLOR: "1"
        },
        forceKillAfter: "2 seconds"
      })
    const cleaned = (output: string) =>
      pipe(
        plain(output),
        String.replaceAll(host, usual),
        String.replaceAll(`${place}/`, ""),
        String.replaceAll(place, ".")
      )
    const turnOf = ({ isBeside, mark, text: command }: Asked) =>
      Effect.gen(function* () {
        const line = Array.flatten(shellLines(String.replace(command, / \|\|.*$/, "")))
        if (mark === "$?") {
          return Option.some(Turn.cases.Asked.make({ line, output: [] }))
        }
        const isLook = mark === "$<"
        const [file, ...words] = String.split(command, " ")
        // One ends with a slash, and the next begins with one.
        const ranges = Array.filter(String.split(Array.join(words, " "), /(?<=\/) (?=\/)/), (range) =>
          String.isNonEmpty(range)
        )
        const looks =
          ranges.length === 0
            ? `cat ${file}`
            : Array.join(
                Array.map(ranges, (range) => `sed -n '${range}p' ${file}`),
                "; echo; "
              )
        const process = yield* spawner.spawn(start(isLook ? looks : command))
        const printed = yield* Ref.make("")
        const reading = Stream.runForEach(Stream.decodeText(process.stdout), (each) =>
          Ref.update(printed, (before) => `${before}${each}`)
        )
        if (isBeside) {
          yield* Effect.forkScoped(reading)
          yield* Effect.sleep("2500 millis")
        } else {
          yield* reading
          if ((yield* process.exitCode) !== 0 && !String.includes(command, "||")) {
            return yield* new WrongCommand({ guide, command, output: yield* Ref.get(printed) })
          }
        }
        const output = String.trimEnd(cleaned(yield* Ref.get(printed)))
        if (isLook) {
          return output === ""
            ? yield* new WrongCommand({ guide, command, output: "There are no such lines" })
            : Option.some(Turn.cases.Opened.make({ file, lines: linesOf(outOfBlock(output), []) }))
        }
        return mark === "$$"
          ? Option.none()
          : Option.some(Turn.cases.Asked.make({ line, output: linesFor(command, output) }))
      })
    return Array.getSomes(yield* Effect.scoped(Effect.forEach(askedIn(text), (asked) => turnOf(asked))))
  })

  const Kept = Schema.fromJsonString(Schema.Array(Turn))
  return Sessions.of({
    run: (guide, text) =>
      Effect.gen(function* () {
        const key = yield* digestHex(Digest.sha256, new TextEncoder().encode(`${version}\n${text}`))
        const file = `${kept}/${key}.json`
        const before = yield* Effect.option(
          Effect.flatMap(fs.readFileString(file), (json) => Schema.decodeEffect(Kept)(json))
        )
        if (Option.isSome(before)) {
          return before.value
        }
        const turns = yield* perform(guide, text, `${folder}/${guide}-${String.takeLeft(key, 8)}`)
        yield* fs.writeFileString(file, yield* Schema.encodeEffect(Kept)(turns))
        return turns
      }).pipe(
        Effect.catchTag(["PlatformError", "SchemaError"], (error) =>
          Effect.fail(new WrongCommand({ guide, command: text, output: error.message }))
        )
      )
  })
})

export const layer = Layer.effect(Sessions, make).pipe(Layer.provide(Digest.layerWebCrypto))

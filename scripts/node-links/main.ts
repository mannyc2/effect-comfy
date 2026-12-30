/**
 * Counts which node classes workflows link, for `NodeSuggestions` to rank by.
 *
 *   bun run node-links:update
 *
 * The workflows are the templates of the newest recording (`docs/fixtures.md`)
 * and the examples of the node packs in `packs.json`, which names a commit of
 * each: those of the 1,000 packs people download most whose license lets their
 * files be passed on. It fetches the examples from GitHub into a temporary
 * folder, and nothing of them stays but the counts, in
 * `packages/effect-comfy/src/workflow/internal/nodeLinks.ts`.
 *
 * It needs git, and takes about half a minute. A pack that cannot be read stops
 * it before it writes, or the table would lose that pack's counts unnoticed:
 * take one that is gone from GitHub out of `packs.json`.
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Console, Effect, FileSystem, Layer, Option, Path, Record, Schema, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { layer, recorded, Recording } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { EditorWorkflow } from "../../packages/effect-comfy/src/workflow/index.ts"
import { type Linked, linked, tableOf } from "./Count.ts"

const table = new URL("../../packages/effect-comfy/src/workflow/internal/nodeLinks.ts", import.meta.url)

const Packs = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))

class PackError extends Schema.TaggedError<PackError, { readonly brand: unique symbol }>()("PackError", {
  repository: Schema.String,
  reason: Schema.String
}) {
  override get message(): string {
    return `${this.repository}: ${this.reason}`
  }
}

// Asks for no password, reads no login of this machine's, writes no symbolic
// link, and leaves out what Git LFS holds.
const settings = ["-c", "credential.helper=", "-c", "core.symlinks=false", "-c", "core.hooksPath=/dev/null"]
const env = { GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", GIT_LITERAL_PATHSPECS: "1" }

// What a git command printed in `folder`, given `input`.
const git = (folder: string, args: ReadonlyArray<string>, input = "") =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", [...settings, ...args], {
          cwd: folder,
          env,
          extendEnv: true,
          forceKillAfter: "5 seconds",
          stdin: Stream.make(new TextEncoder().encode(input))
        })
      )
      const [printed, problem, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode
        ],
        { concurrency: 3 }
      )
      return code === ChildProcessSpawner.ExitCode(0)
        ? printed
        : yield* Effect.fail({ message: `git ${args[0]} exited with ${code}: ${String.trim(problem)}` })
    })
  )

// Where packs keep their examples. The other JSON files of a pack are settings,
// translations and model configs, some of them large.
const isExample = (file: string): boolean =>
  /\.json$/i.test(file) && /example|sample|demo|workflow|template/i.test(file)

// A line of `git ls-tree -r`: "100644 blob <id>\t<file>". A submodule is a "commit".
const blobOf = (line: string) => {
  const [, id, file] = /^\d+ blob (\w+)\t(.+)$/s.exec(line) ?? []
  return id === undefined || file === undefined || !isExample(file) ? Option.none() : Option.some({ id, file })
}

// What the workflows of a source link, and how many of them could not be read.
interface Counted {
  readonly source: string
  readonly links: ReadonlyArray<Linked>
  readonly unread: number
}

const linkedIn = (source: string, workflows: ReadonlyArray<unknown>): Counted => {
  const read = Array.map(workflows, (workflow) => ({
    workflow,
    links: Option.flatMap(decodeWorkflow(workflow), (each) => linked(each))
  }))
  return {
    source,
    links: Array.flatMap(read, ({ links }) => Option.getOrElse(links, () => [])),
    // The other JSON files of a pack are no workflows, or in the API format.
    unread: Array.filter(read, ({ links, workflow }) => Option.isNone(links) && isEditor(workflow)).length
  }
}

const isEditor = Schema.is(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) }))
const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))
const decodeWorkflow = Schema.decodeUnknownOption(EditorWorkflow.EditorWorkflow)

const linkedByPack = (repository: string, commit: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: "node-links-" })
      yield* git(folder, ["init", "--quiet"])
      yield* git(folder, ["remote", "add", "origin", `https://github.com/${repository}.git`])
      yield* git(folder, ["fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", commit])
      const tree = yield* git(folder, ["ls-tree", "-r", "-z", commit])
      const examples = Array.getSomes(Array.map(String.split(tree, "\0"), (line) => blobOf(line)))
      if (Array.isReadonlyArrayEmpty(examples)) {
        return linkedIn(repository, [])
      }
      // `checkout` would fetch the files that are missing one by one.
      yield* git(
        folder,
        ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "--stdin", "origin"],
        Array.join(
          Array.map(examples, ({ id }) => id),
          "\n"
        )
      )
      yield* git(
        folder,
        ["checkout", "--quiet", commit, "--pathspec-from-file=-", "--pathspec-file-nul"],
        Array.join(
          Array.map(examples, ({ file }) => file),
          "\0"
        )
      )
      const texts = yield* Effect.forEach(examples, ({ file }) => fs.readFileString(path.join(folder, file)))
      return linkedIn(repository, Array.getSomes(Array.map(texts, (text) => decodeJson(text))))
    })
  ).pipe(
    Effect.timeout("2 minutes"),
    Effect.retry({ times: 2 }),
    Effect.mapError(({ message }) => new PackError({ repository, reason: message }))
  )

const header = `/**
 * How many of ComfyUI's templates, and of the packs in
 * \`scripts/node-links/packs.json\`, link an output of one node class to an
 * input of another: by the class that the link comes from, the number of its
 * output, the class that it goes to, and the name of its input.
 * Written by \`bun run node-links:update\`.
 *
 * Load it with \`import()\` only, so that a page has it when it asks for it.
 */
import type { NodeLinks } from "./nodeRanking.ts"
`

const encodeTable = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// What the examples of every pack link, each pack's apart.
const linkedByPacks = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const packs = yield* Schema.decodeEffect(Packs)(
    yield* fs.readFileString(yield* path.fromFileUrl(new URL("packs.json", import.meta.url)))
  )
  const [read, unread] = yield* Effect.partition(
    Record.toEntries(packs),
    ([repository, commit]) => linkedByPack(repository, commit),
    { concurrency: 8 }
  )
  if (Array.isReadonlyArrayNonEmpty(unread)) {
    yield* Console.error(
      Array.join(
        Array.map(unread, ({ message }) => message),
        "\n"
      )
    )
    return yield* Effect.fail(`${unread.length} packs could not be read, so the table was not written`)
  }
  return read
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const templates = yield* (yield* Recording).templates
  const byTemplate = Array.map(templates, ({ name, workflow }) => linkedIn(name, [workflow]))
  const byPack = yield* linkedByPacks
  const sources = [...byTemplate, ...byPack]
  const links = yield* encodeTable(tableOf(Array.map(sources, (source) => source.links)))
  yield* fs.writeFileString(yield* path.fromFileUrl(table), `${header}\nexport const nodeLinks: NodeLinks = ${links}\n`)
  yield* Console.log(`Counted ${byTemplate.length} templates and ${byPack.length} packs`)
  // Group nodes, which older editors had, and files that are damaged or not saved by ComfyUI.
  const unread = Array.filter(sources, (source) => source.unread > 0)
  yield* Console.log(
    Array.join(["Workflows not read:", ...Array.map(unread, (each) => `${each.unread} of ${each.source}`)], "\n  ")
  )
})

const newest = Layer.unwrap(Effect.map(Effect.fromOption(Array.last(recorded)), (version) => layer(version)))

program.pipe(Effect.provide(Layer.provideMerge(newest, NodeServices.layer)), NodeRuntime.runMain)

import { NodeServices } from "@effect/platform-node"
import { Array, Config, Effect, Queue, Schema, Semaphore, Stream, String } from "effect"
import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite"
import { defineConfig, normalizePath, type Plugin } from "vite"
import { all } from "./scripts/all.ts"
import { forPage } from "./src/program/forPage.ts"

const here = import.meta.dirname
const written = `${here}/.generated/public`
// Written as the watcher names what changed, without a `..`.
const sources = Array.map(
  ["guides", "samples", "workflows", "../cli/src", "../../packages/effect-comfy/src"],
  (folder) => normalizePath(`${here}/${folder}/`)
)

// It fills the machine and writes the same files each time, so it runs once at a time.
// oxlint-disable-next-line effecttsgo/strict-effect-provide -- Vite calls it, so each time is a program of its own
const write = Semaphore.makeUnsafe(1).withPermit(Effect.provide(all, NodeServices.layer))

/** Writes what the pages show before Vite reads it, and again in `vite dev` when a source of it changes. */
const pages = (): Plugin => ({
  name: "docs:pages",
  applyToEnvironment: ({ name }) => name === "client",
  buildStart: () => Effect.runPromise(write),
  configureServer: ({ watcher, ws }) => {
    watcher.add(sources)
    // Of the changes that come while it writes, one is enough to write it all again.
    const changes = Stream.callback<string>(
      (queue) =>
        Effect.sync(() =>
          watcher.on("change", (file) => {
            if (Array.some(sources, (folder) => String.startsWith(normalizePath(file), folder))) {
              Queue.offerUnsafe(queue, file)
            }
          })
        ),
      { bufferSize: 1, strategy: "sliding" }
    )
    // `all` has said what went wrong, and the next change is another try.
    const again = Effect.ignore(
      Effect.andThen(
        write,
        Effect.sync(() => ws.send({ type: "full-reload" }))
      )
    )
    Effect.runFork(Stream.runForEach(changes, () => again))
  }
})

/** The programs that pages show are written for Node. This makes them run in the page. */
const programs = (): Plugin => ({
  name: "docs:programs",
  enforce: "pre",
  transform: {
    filter: { id: /\/samples\/programs\/.*\.ts$/ },
    handler: (code) =>
      forPage(code, {
        platform: "/src/program/platform.ts",
        tests: "/src/program/tests.ts",
        browser: "/src/program/browser.ts",
        server: "/src/program/server.ts"
      })
  }
})

const text = (name: string, usual: string) => Config.String(name).pipe(Config.withDefault(usual))
const settings = Config.all({
  // `DOCS_OUT` keeps a build apart from one that someone looks at.
  out: text("DOCS_OUT", "dist"),
  // `DOCS_PAGES=/,/guides` writes the first page and all under `/guides` alone, while you work on them.
  pages: text("DOCS_PAGES", ""),
  // Where the reference links to the library's code: a tag, or the commit that GitHub Actions builds.
  ref: Config.String("DOCS_REF").pipe(Config.orElse(() => text("GITHUB_SHA", "main")))
})
/** What takes the place of a name in the code has to be code itself. */
const Code = Schema.Record(Schema.String, Schema.fromJsonString(Schema.String))

const config = Effect.gen(function* () {
  const { out, pages: wanted, ref } = yield* settings
  const define = yield* Schema.encodeEffect(Code)({
    "import.meta.env.PAGES": `${written}/data`,
    "import.meta.env.DOCS_PAGES": wanted,
    "import.meta.env.DOCS_REF": ref
  })
  return {
    publicDir: written,
    plugins: [programs(), pages(), htmlServer({ entry: "/src/entry.server.ts" })],
    define,
    resolve: { conditions: ["@effect-comfy/source", "module", "browser", "development|production"] },
    build: { target: "es2022" as const, outDir: out }
  }
})

export default defineConfig(() => Effect.runPromise(config))

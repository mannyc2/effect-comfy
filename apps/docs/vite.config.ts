import { NodeServices } from "@effect/platform-node"
import { Array, Config, Effect, Schema, String } from "effect"
import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite"
import { defineConfig, type Plugin } from "vite"
import { all } from "./scripts/all.ts"
import { forPage } from "./src/program/forPage.ts"

const here = import.meta.dirname
const written = `${here}/.generated/public`
const sources = [`${here}/guides`, `${here}/samples`, `${here}/workflows`, `${here}/../../packages/effect-comfy/src`]

const write = () => Effect.runPromise(Effect.provide(all, NodeServices.layer))

/** Writes what the pages show before Vite reads it, and again in `vite dev` when a source of it changes. */
const pages = (): Plugin => ({
  name: "docs:pages",
  applyToEnvironment: ({ name }) => name === "client",
  buildStart: write,
  configureServer: ({ watcher, ws }) => {
    watcher.add(sources)
    watcher.on("change", (file) => {
      if (Array.some(sources, (folder) => String.startsWith(file, folder))) {
        void write().then(() => ws.send({ type: "full-reload" }))
      }
    })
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
        browser: "/src/program/browser.ts"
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

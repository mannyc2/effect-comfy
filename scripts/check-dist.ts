/**
 * Checks the published packages as npm users get them, after `bun run build`.
 *
 * Each workspace package that is not private is packed with `bun pm pack`, as
 * the release packs it, and unpacked into the `node_modules` of a consumer in
 * a temporary folder, next to links to the repo's copies of its dependencies.
 * Then:
 *
 * - Each package must hold its `LICENSE` and the files its source maps map
 *   from, declarations only when it has entry points to import, no leftover
 *   `workspace:` references in its packed `package.json`, and a
 *   `#!/usr/bin/env node` shebang on each `bin` file.
 * - Node imports every entry point the packages export, and loads the table of
 *   `NodeSuggestions.defaultLinks`, which none of them does.
 * - `tsc` type-checks a module that imports every entry point and exports
 *   each value they export, with `skipLibCheck: false` and without the
 *   `@effect-comfy/source` condition, so against `dist/`, as Effect's
 *   `check-dist-types` does. It also writes the module's declarations, which
 *   must name each value's type: a public type that uses one the package
 *   does not export fails here (TS4023), as it fails for a user who exports
 *   such a value from a project that writes declarations.
 * - Bun bundles a page that only calls a host, which must leave out what the
 *   host runs. A bundler keeps a call at the top level of a module, and all it
 *   needs, unless a `@__PURE__` comment marks it, so one unmarked call can bring
 *   it all into every page. What the host runs must leave that table in a file
 *   of its own, to load when it is asked for.
 * - Each package's `bin` runs with `--version`, which prints its version.
 * - TypeScript 7.1 compiles that module too, through each content mapper the
 *   packages hold. This fails when the mapper does not start or answer, and when
 *   the packages lack the file it answers for: then its types never show up, and
 *   nothing says why.
 * - The library holds every file that ComfyUI loads of the `effect-comfy-bridge`
 *   add-on, which `effect-comfy/local` has it load from there.
 *
 *   node scripts/check-dist.ts
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Console, Effect, FileSystem, Option, Path, Record, Result, Schema, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { entryPoints } from "./entry-points.ts"

class CheckError extends Schema.TaggedError<CheckError, { readonly brand: unique symbol }>()("CheckError", {
  step: Schema.String,
  message: Schema.String
}) {}

const Manifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  private: Schema.optional(Schema.Boolean),
  exports: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  bin: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  typescript: Schema.optional(
    Schema.Struct({ contentMapper: Schema.Struct({ extensions: Schema.Array(Schema.String) }) })
  ),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
type Manifest = typeof Manifest.Type

const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(Manifest))
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// What the runner prints: for each entry point, the names it exports, each
// with the names a namespace among them exports (none for any other value).
const Exported = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Array(Schema.String)))
)

// Imports each entry point named on its command line, and prints `Exported`.
const runner = `const exported = {}
for (const specifier of process.argv.slice(2)) {
  const entry = await import(specifier)
  exported[specifier] = Object.fromEntries(
    Object.entries(entry).map(([name, value]) => [
      name,
      Object.prototype.toString.call(value) === "[object Module]" ? Object.keys(value) : []
    ])
  )
}
process.stdout.write(JSON.stringify(exported))
`

// Prints how many sources link a decoded picture to `SaveImage`, by the table
// that is loaded only here.
const linksRunner = `import { Effect } from "effect"
import { NodeSuggestions } from "effect-comfy/workflow"
const links = await Effect.runPromise(NodeSuggestions.defaultLinks)
process.stdout.write(String(links.VAEDecode[0].SaveImage.images))
`

// Runs a command, and gives what it printed on stdout, or fails with that
// unless it exits with 0. Its stderr goes to ours. `env` adds to our environment.
const run = Effect.fnUntraced(function* (
  step: string,
  cwd: string,
  command: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const options = { cwd, env, extendEnv: true, stderr: "inherit", forceKillAfter: "5 seconds" } as const
  const [stdout, code] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(ChildProcess.make(command, args, options)), (handle) =>
      Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], { concurrency: 2 })
    )
  ).pipe(Effect.mapError((error) => new CheckError({ step, message: error.message })))
  return code === ChildProcessSpawner.ExitCode(0)
    ? String.trim(stdout)
    : yield* new CheckError({ step, message: `${command} exited with ${code}\n${stdout}` })
})

interface Package {
  readonly dir: string
  readonly manifest: Manifest
}

// The workspace packages npm gets: those under packages/ and apps/ that are
// not private.
const published = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dirs = yield* Effect.forEach(["packages", "apps"], (group) =>
    Effect.map(fs.readDirectory(path.join(root, group)), (names) =>
      Array.map(Array.sort(names, String.Order), (name) => path.join(root, group, name))
    )
  )
  const manifests = yield* Effect.forEach(Array.flatten(dirs), (dir) =>
    Effect.map(Effect.option(fs.readFileString(path.join(dir, "package.json"))), (text) => [dir, text] as const)
  )
  const all = yield* Effect.forEach(
    Array.filterMap(manifests, ([dir, text]) =>
      Option.match(text, { onNone: () => Result.failVoid, onSome: (json) => Result.succeed([dir, json] as const) })
    ),
    ([dir, json]) =>
      Effect.mapBoth(decodeManifest(json), {
        onSuccess: (manifest): Package => ({ dir, manifest }),
        onFailure: (error) => new CheckError({ step: `read ${dir}`, message: error.message })
      })
  )
  return Array.filter(all, (pkg) => pkg.manifest.private !== true)
})

// Packs a package as the release does, and unpacks it where Node and tsc
// find it by name.
const install = Effect.fnUntraced(function* (pkg: Package, tarballs: string, modules: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const tarball = yield* run(`pack ${pkg.manifest.name}`, pkg.dir, "bun", [
    "pm",
    "pack",
    "--quiet",
    "--destination",
    tarballs
  ])
  const target = path.join(modules, pkg.manifest.name)
  yield* fs.makeDirectory(target, { recursive: true })
  yield* run(`unpack ${pkg.manifest.name}`, target, "tar", ["-xzf", tarball, "--strip-components=1"])
  const step = `contents of ${pkg.manifest.name}`
  const problems = yield* Effect.mapError(
    contentProblems(pkg.manifest, target),
    (error) => new CheckError({ step, message: error.message })
  )
  yield* Array.match(problems, {
    onEmpty: () => Effect.void,
    onNonEmpty: (all) => Effect.fail(new CheckError({ step, message: Array.join(all, "; ") }))
  })
})

const SourceMap = Schema.fromJsonString(
  Schema.Struct({ sourceRoot: Schema.optional(Schema.String), sources: Schema.Array(Schema.String) })
)

// The comment by which a compiled file names its source map.
const sourceMappingUrl = /\/\/# sourceMappingURL=(\S+)\s*$/u

// What keeps an unpacked package from holding what it needs, and nothing it
// cannot use: its license, no leftover `workspace:` specs in its manifest,
// the source map each compiled file names and the files each map maps from,
// declarations only when it has entry points to import, and a Node shebang on
// every `bin` file.
const contentProblems = Effect.fnUntraced(function* (manifest: Manifest, target: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = yield* fs.readDirectory(target, { recursive: true })
  const unpacked = yield* decodeManifest(yield* fs.readFileString(path.join(target, "package.json")))
  const workspaceDeps = Array.flatMap(
    [
      ["dependencies", unpacked.dependencies],
      ["peerDependencies", unpacked.peerDependencies],
      ["optionalDependencies", unpacked.optionalDependencies]
    ] as const,
    ([section, deps]) =>
      Array.filterMap(Record.toEntries(deps ?? {}), ([name, spec]) =>
        String.includes(spec, "workspace:") ? Result.succeed(`${section}.${name} (${spec})`) : Result.failVoid
      )
  )
  const badBins = yield* Effect.forEach(Record.toEntries(unpacked.bin ?? {}), ([bin, file]) =>
    Effect.map(Effect.option(fs.readFileString(path.join(target, file))), (text) =>
      Option.exists(text, (content) => String.startsWith(content, "#!/usr/bin/env node\n"))
        ? Option.none()
        : Option.some(`bin ${bin} (${file}) does not start with #!/usr/bin/env node`)
    )
  )
  const lacking = (paths: ReadonlyArray<string>) => Array.dedupe(Array.filter(paths, (p) => !Array.contains(files, p)))
  const compiled = Array.filter(files, (file) => String.endsWith(file, ".js") || String.endsWith(file, ".d.ts"))
  const named = yield* Effect.forEach(compiled, (file) =>
    Effect.map(fs.readFileString(path.join(target, file)), (text) =>
      Option.map(
        Option.flatMap(String.match(text, sourceMappingUrl), (match) => Option.fromNullishOr(match[1])),
        (url) => path.relative(target, path.resolve(target, path.dirname(file), url))
      )
    )
  )
  const maps = Array.filter(files, (file) => String.endsWith(file, ".map"))
  const sources = yield* Effect.forEach(maps, (map) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(path.join(target, map)), (text) => Schema.decodeEffect(SourceMap)(text)),
      (decoded) =>
        Array.map(decoded.sources, (source) =>
          path.relative(target, path.resolve(target, path.dirname(map), decoded.sourceRoot ?? "", source))
        )
    )
  )
  const unnamed = lacking(Array.getSomes(named))
  const unmapped = lacking(Array.flatten(sources))
  const declarations = Array.filter(files, (file) => String.endsWith(file, ".d.ts"))
  return [
    ...Array.getSomes([
      Array.contains(files, "LICENSE") ? Option.none() : Option.some("no LICENSE"),
      Option.map(
        Array.head(workspaceDeps),
        (first) => `${workspaceDeps.length} unresolved workspace dependencies in package.json, such as ${first}`
      ),
      Option.map(
        Array.head(unnamed),
        (first) => `${unnamed.length} source maps its files name but it does not hold, such as ${first}`
      ),
      Option.map(
        Array.head(unmapped),
        (first) => `source maps of ${unmapped.length} files it does not hold, such as ${first}`
      ),
      manifest.exports === undefined
        ? Option.map(
            Array.head(declarations),
            (first) => `declarations, such as ${first}, but no entry point to import them from`
          )
        : Option.none()
    ]),
    ...Array.getSomes(badBins)
  ]
})

// Links a dependency the packages do not include to the repo's copy of it,
// falling back to a package's own `node_modules` when it is not hoisted to the
// workspace root.
const link = Effect.fnUntraced(function* (
  root: string,
  packages: ReadonlyArray<Package>,
  modules: string,
  name: string
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const candidates = [
    path.join(root, "node_modules", name),
    ...Array.filterMap(packages, (pkg) =>
      Record.has(pkg.manifest.dependencies ?? {}, name) ||
      Record.has(pkg.manifest.peerDependencies ?? {}, name) ||
      Record.has(pkg.manifest.optionalDependencies ?? {}, name)
        ? Result.succeed(path.join(pkg.dir, "node_modules", name))
        : Result.failVoid
    )
  ]
  const found = yield* Effect.findFirst(candidates, (candidate) => fs.exists(candidate))
  const copy = yield* fs.realPath(Option.getOrElse(found, () => path.join(root, "node_modules", name)))
  const linked = path.join(modules, name)
  yield* fs.makeDirectory(path.dirname(linked), { recursive: true })
  yield* fs.symlink(copy, linked)
})

// A module that imports every entry point and exports each value they export,
// so that writing its declarations names the type of each.
const consumerModule = (exported: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>>) => {
  const entries = Record.toEntries(exported)
  const imports = Array.map(entries, ([specifier], i) => `import * as E${i} from "${specifier}"`)
  const values = Array.flatMap(entries, ([, names], i) =>
    Array.flatMap(Record.toEntries(names), ([name, members]) =>
      Array.isReadonlyArrayNonEmpty(members)
        ? Array.map(members, (member) => `export const e${i}_${name}_${member} = E${i}.${name}.${member}`)
        : [`export const e${i}_${name} = E${i}.${name}`]
    )
  )
  return Array.join([...imports, ...values, ""], "\n")
}

// What Bun says each file it wrote is made of.
const BuildReport = Schema.fromJsonString(
  Schema.Struct({
    outputs: Schema.Record(
      Schema.String,
      Schema.Struct({
        inputs: Schema.Record(Schema.String, Schema.Struct({ bytesInOutput: Schema.Finite })),
        imports: Schema.Array(Schema.Struct({ path: Schema.String, kind: Schema.String }))
      })
    )
  })
)

// Bundles a page for the browser, and gives the files that some of it comes
// from: those it loads `atStart`, and those `onDemand`, by an `import()`.
const bundledFiles = Effect.fnUntraced(function* (consumer: string, name: string, source: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const step = `bundle ${name}`
  yield* fs.writeFileString(path.join(consumer, `${name}.mjs`), source)
  yield* run(step, consumer, "bun", [
    "build",
    `${name}.mjs`,
    "--minify",
    "--target=browser",
    "--splitting",
    `--metafile=${name}.json`,
    `--outdir=${name}.bundle`
  ])
  const report = yield* Effect.mapError(
    Effect.flatMap(fs.readFileString(path.join(consumer, `${name}.json`)), (text) =>
      Schema.decodeEffect(BuildReport)(text)
    ),
    (error) => new CheckError({ step, message: error.message })
  )
  const asked = Array.flatMap(Record.values(report.outputs), ({ imports }) =>
    Array.filter(imports, ({ kind }) => kind === "dynamic-import")
  )
  const [onDemand, atStart] = Array.partition(Record.toEntries(report.outputs), ([output, { inputs }]) => {
    const files = Record.keys(Record.filter(inputs, ({ bytesInOutput }) => bytesInOutput > 0))
    return Array.some(asked, (each) => each.path === output) ? Result.succeed(files) : Result.fail(files)
  })
  return { atStart: Array.flatten(atStart), onDemand: Array.flatten(onDemand) }
})

// What a host runs and the pages that call it have no use for: the handlers and
// the host's own routes, and the counts `SuggestNodes` ranks by.
const hostFiles = ["dist/ComfyHandlers.js", "dist/internal/host.js"]
const linkCounts = "dist/workflow/internal/nodeLinks.json"

const holds = (files: ReadonlyArray<string>, file: string) =>
  Array.some(files, (bundled) => String.endsWith(bundled, `/effect-comfy/${file}`))

const checkRemotePage = Effect.fnUntraced(function* (consumer: string) {
  const step = "bundle a page that only calls a host"
  const page = yield* bundledFiles(
    consumer,
    "remote-page",
    `import { ComfyClient } from "effect-comfy"
export const layers = [ComfyClient.layerRemote, ComfyClient.layerRemoteHttp]
`
  )
  // Without a bundle that must hold them, a file that was renamed would pass.
  const host = yield* bundledFiles(
    consumer,
    "host",
    `import { ComfyHost } from "effect-comfy"
export const layer = ComfyHost.layer
`
  )
  yield* Effect.forEach(
    [...Array.map(hostFiles, (file) => [file, host.atStart] as const), [linkCounts, host.onDemand] as const],
    ([file, ofHost]) =>
      holds([...page.atStart, ...page.onDemand], file)
        ? new CheckError({ step, message: `it holds ${file}: which top-level call that needs it is not marked pure?` })
        : holds(ofHost, file)
          ? Effect.void
          : new CheckError({
              step,
              message: `a host's bundle does not hold ${file} where it should: renamed, or imported in another way?`
            }),
    { discard: true }
  )
  yield* Console.log("Bundled a page that only calls a host, without what the host runs")
})

// Compiles the consumer through a package's content mapper. No ComfyUI is
// running for it to ask.
const compileMapped = Effect.fnUntraced(function* (
  root: string,
  consumer: string,
  name: string,
  extensions: ReadonlyArray<string>
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const step = `compile through ${name}`
  const project = path.join(consumer, "mapped")
  yield* fs.makeDirectory(project)
  yield* fs.writeFileString(
    path.join(project, "tsconfig.json"),
    yield* encodeJson({
      compilerOptions: { noEmit: true, strict: true, module: "NodeNext", skipLibCheck: true, types: [] },
      contentMappers: [{ package: name }],
      files: ["../consumer.ts"]
    })
  )
  const tsc = path.join(root, "node_modules", "typescript-7.1", "bin", "tsc")
  const files = yield* run(step, project, tsc, ["--runExternalCode", "--listFiles"], {
    HOME: project,
    COMFYUI_URL: "http://127.0.0.1:1"
  })
  yield* Effect.forEach(
    extensions,
    (extension) =>
      Array.some(String.split(files, "\n"), (file) => String.endsWith(file, extension))
        ? Effect.void
        : new CheckError({ step, message: `the packages lead TypeScript to no ${extension} file to ask it about` }),
    { discard: true }
  )
  yield* Console.log(`Compiled a project through the content mapper of ${name}`)
})

// The add-on is copied into the library's `dist/`, and its `files` pick the copy's
// files by their endings, so a new kind of file could be left out of either.
const checkAddOn = Effect.fnUntraced(function* (root: string, modules: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const addOn = path.join(root, "comfyui/effect-comfy-bridge")
  const packed = path.join(modules, "effect-comfy/dist/comfyui/effect-comfy-bridge")
  const parts = yield* Effect.forEach(["bridge", "on_demand"], (part) =>
    Effect.map(fs.readDirectory(path.join(addOn, part)), (files) => Array.map(files, (file) => path.join(part, file)))
  )
  const expected = [
    "__init__.py",
    "LICENSE",
    ...Array.filter(Array.flatten(parts), (file) => path.basename(file) !== "__pycache__")
  ]
  const missing = yield* Effect.filter(expected, (file) =>
    Effect.map(fs.exists(path.join(packed, file)), (there) => !there)
  )
  return yield* Array.isReadonlyArrayNonEmpty(missing)
    ? new CheckError({
        step: "contents of effect-comfy",
        message: `the add-on for ComfyUI lacks ${Array.join(missing, ", ")}`
      })
    : Effect.void
})

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url))
  const packages = yield* published(root)
  const names = Array.map(packages, (pkg) => pkg.manifest.name)

  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "effect-comfy-dist-" })
  const consumer = path.join(temp, "consumer")
  const modules = path.join(consumer, "node_modules")
  yield* Effect.forEach(packages, (pkg) => install(pkg, path.join(temp, "tarballs"), modules), { discard: true })
  yield* checkAddOn(root, modules)
  const dependencies = Array.dedupe(
    Array.flatMap(packages, ({ manifest }) =>
      Array.filter(
        [...Record.keys(manifest.dependencies ?? {}), ...Record.keys(manifest.peerDependencies ?? {})],
        (name) => !Array.contains(names, name)
      )
    )
  )
  yield* Effect.forEach(dependencies, (name) => link(root, packages, modules, name), { discard: true })
  yield* fs.writeFileString(
    path.join(consumer, "package.json"),
    yield* encodeJson({ name: "consumer", private: true, type: "module" })
  )

  const specifiers = Array.flatMap(packages, ({ manifest }) => entryPoints(manifest))
  yield* fs.writeFileString(path.join(consumer, "runner.mjs"), runner)
  const exported = yield* Effect.mapError(
    Schema.decodeEffect(Exported)(
      yield* run("import every entry point", consumer, "node", ["runner.mjs", ...specifiers])
    ),
    (error) => new CheckError({ step: "import every entry point", message: error.message })
  )
  yield* Console.log(`Imported ${Array.join(specifiers, ", ")}`)

  yield* fs.writeFileString(path.join(consumer, "links.mjs"), linksRunner)
  const sources = yield* run("load the link counts", consumer, "node", ["links.mjs"])
  yield* Number(sources) > 0
    ? Console.log(`Loaded the link counts: ${sources} sources link VAEDecode to SaveImage`)
    : new CheckError({ step: "load the link counts", message: `VAEDecode to SaveImage has "${sources}"` })

  yield* fs.writeFileString(path.join(consumer, "consumer.ts"), consumerModule(exported))
  yield* fs.writeFileString(
    path.join(consumer, "tsconfig.json"),
    yield* encodeJson({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        skipLibCheck: false,
        declaration: true,
        emitDeclarationOnly: true,
        outDir: "out",
        types: ["node"],
        typeRoots: [path.join(root, "node_modules", "@types")]
      },
      files: ["consumer.ts"]
    })
  )
  yield* run("type-check a consumer", consumer, path.join(root, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"])
  yield* Console.log("Type-checked a consumer that exports every value, against dist/")

  yield* checkRemotePage(consumer)

  yield* Effect.forEach(
    packages,
    ({ manifest }) =>
      Effect.forEach(Record.toEntries(manifest.bin ?? {}), ([bin, file]) =>
        Effect.flatMap(
          run(`${bin} --version`, consumer, "node", [path.join(modules, manifest.name, file), "--version"]),
          (printed) =>
            printed === `${bin} v${manifest.version}`
              ? Console.log(`${bin} --version: ${printed}`)
              : new CheckError({ step: `${bin} --version`, message: `printed "${printed}", not v${manifest.version}` })
        )
      ),
    { discard: true }
  )

  yield* Effect.forEach(
    packages,
    ({ manifest: { name, typescript } }) =>
      typescript === undefined ? Effect.void : compileMapped(root, consumer, name, typescript.contentMapper.extensions),
    { discard: true }
  )
})

main.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)

/**
 * Dev-aid script that lists every public entrypoint, barrel module, and direct
 * file exported by one or more TypeScript packages (`repos/effect/packages/effect`
 * by default), with JSDoc summaries, `@stability`/`@since` tags, and exported
 * symbol names.
 *
 *   node scripts/pkg-exports.ts [pkg-dir...] [--json]
 *   node scripts/pkg-exports.ts [pkg-dir...] --check <audit.md> [--strict-rows]
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Formatter,
  IgnoreFile,
  Option,
  Order,
  Path,
  PathFilter,
  Predicate,
  Record,
  Result,
  Schema,
  String
} from "effect"
import { Argument, Command, Flag } from "effect/cli"

const DEFAULT_PACKAGES: ReadonlyArray<string> = ["repos/effect/packages/effect"]

class ExportCheckError extends Schema.TaggedError<ExportCheckError, { readonly brand: unique symbol }>()(
  "ExportCheckError",
  {
    message: Schema.String
  }
) {}

const ExportTarget = Schema.Union([
  Schema.String,
  Schema.Struct({
    bun: Schema.optional(Schema.String),
    types: Schema.optional(Schema.String),
    default: Schema.optional(Schema.String)
  })
])

const PackageManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    exports: Schema.Record(Schema.String, Schema.Unknown)
  })
)

const decodeExportTarget = Schema.decodeUnknownOption(ExportTarget)

interface ExportEntry {
  readonly packageName: string
  readonly subpath: string
  readonly name: string
  readonly spec: string
  readonly kind: "re-export" | "barrel" | "direct"
  readonly stability: string
  readonly since: string
  readonly file: string
  readonly summary: string
  readonly exportCount: number
  readonly sampleExports: ReadonlyArray<string>
}

interface PackageReport {
  readonly name: string
  readonly version: string
  readonly total: number
  readonly entries: ReadonlyArray<ExportEntry>
}

const cleanJsDoc = (block: string) => {
  const lines = Array.map(String.split(block, "\n"), (line) => String.trim(String.replace(line, /^\s*\*\s?/, "")))
  const tag = (prefix: string) =>
    Option.match(
      Array.findFirst(lines, (line) => String.startsWith(line, prefix)),
      { onNone: () => "", onSome: (line) => String.trim(String.slice(line, prefix.length)) }
    )
  const prose: Array<string> = []
  for (const line of lines) {
    if (String.startsWith(line, "@") || (line === "" && prose.length > 0)) {
      break
    }
    if (line !== "") {
      prose.push(line)
    }
  }
  return { summary: Array.join(prose, " "), stability: tag("@stability") || "unknown", since: tag("@since") }
}

const parseDoc = (source: string) => {
  const match =
    /^\s*\/\*\*([\s\S]*?)\*\//.exec(source) ??
    /\/\*\*([\s\S]*?)\*\/\s*export\s+(?:declare\s+)?(?:const|let|function|class|interface|type|namespace)/.exec(source)
  return match === null ? { summary: "", stability: "unknown", since: "" } : cleanJsDoc(match[1] ?? "")
}

const parseSymbols = (source: string): ReadonlyArray<string> =>
  Array.dedupe([
    ...Array.filterMap(
      Array.fromIterable(
        String.matchAll(
          source,
          /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:const|let|function|class|interface|type|namespace|enum)\s+(\w+)/gm
        )
      ),
      (match) => (match[1] === undefined ? Result.failVoid : Result.succeed(match[1]))
    ),
    ...Array.flatMap(
      Array.fromIterable(String.matchAll(source, /^export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*["'][^"']+["'])?/gm)),
      (match) =>
        Array.filterMap(String.split(String.replace(match[1] ?? "", /\/\*[\s\S]*?\*\//g, ""), ","), (part) => {
          const clean = String.trim(String.replace(String.trim(part), /^type\s+/, ""))
          const exported = Array.last(String.split(clean, /\s+as\s+/))
          return Option.isSome(exported) && /^[A-Za-z_]\w*$/.test(exported.value)
            ? Result.succeed(exported.value)
            : Result.failVoid
        })
    )
  ])

const resolveSourceTarget = (value: unknown): Option.Option<string> =>
  Option.flatMap(decodeExportTarget(value), (target) => {
    const raw = Predicate.isString(target) ? target : (target.bun ?? target.default)
    if (!Predicate.isString(raw)) {
      return Option.none()
    }
    if (String.endsWith(raw, ".ts")) {
      return Option.some(raw)
    }
    return String.endsWith(raw, ".js")
      ? Option.some(String.replace(String.replace(raw, /\.js$/, ".ts"), /^\.\/(?:dist|lib)\//, "./src/"))
      : Option.none()
  })

const parseBarrel = (source: string) => {
  const star = Array.filterMap(
    Array.fromIterable(String.matchAll(source, /^export\s+\*(?:\s+as\s+(\w+))?\s+from\s+["'](\.[^"']+)["']/gm)),
    (match) => (match[2] === undefined ? Result.failVoid : Result.succeed({ alias: match[1], rel: match[2] }))
  )
  const named = Array.flatMap(
    Array.fromIterable(String.matchAll(source, /^export\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["']/gm)),
    (match) => {
      const rel = match[2]
      return rel === undefined
        ? []
        : Array.filterMap(String.split(String.replace(match[1] ?? "", /\/\*[\s\S]*?\*\//g, ""), ","), (part) => {
            const exported = Array.last(String.split(String.trim(part), /\s+as\s+/))
            return Option.isSome(exported) && /^[A-Za-z_]\w*$/.test(exported.value)
              ? Result.succeed({ name: exported.value, rel })
              : Result.failVoid
          })
    }
  )
  return { star, named }
}

const collectPackage = Effect.fnUntraced(function* (pkgDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const srcDir = path.join(pkgDir, "src")
  const manifest = yield* Schema.decodeEffect(PackageManifest)(
    yield* fs.readFileString(path.join(pkgDir, "package.json"))
  )
  const seenFiles = new Set<string>()
  const entries: Array<ExportEntry> = []

  const readEntry = Effect.fnUntraced(function* (
    subpath: string,
    name: string,
    kind: ExportEntry["kind"],
    absFile: string
  ) {
    const source = yield* fs.readFileString(absFile)
    const doc = parseDoc(source)
    const symbols = parseSymbols(source)
    entries.push({
      packageName: manifest.name,
      subpath,
      name,
      spec: kind === "direct" ? subpath : `${subpath}/${name}`,
      kind,
      ...doc,
      file: path.relative(".", absFile),
      exportCount: symbols.length,
      sampleExports: Array.take(symbols, 8)
    })
  })

  for (const [key, value] of Record.toEntries(manifest.exports)) {
    if (String.includes(key, "*")) {
      continue
    }
    const resolved = resolveSourceTarget(value)
    if (Option.isNone(resolved)) {
      continue
    }
    const targetFile = path.resolve(pkgDir, resolved.value)
    if (!(yield* fs.exists(targetFile))) {
      continue
    }
    const subpath = key === "." ? manifest.name : `${manifest.name}/${String.slice(key, 2)}`
    if (String.endsWith(targetFile, "/index.ts")) {
      seenFiles.add(targetFile)
      const barrel = parseBarrel(yield* fs.readFileString(targetFile))
      const dir = path.dirname(targetFile)
      for (const { alias, rel } of barrel.star) {
        const abs = path.resolve(dir, rel)
        if (!(yield* fs.exists(abs))) {
          continue
        }
        seenFiles.add(abs)
        const name = alias ?? path.basename(abs, ".ts")
        yield* readEntry(subpath, name, "barrel", abs)
      }
      for (const { name, rel } of barrel.named) {
        const abs = path.resolve(dir, rel)
        if (yield* fs.exists(abs)) {
          yield* readEntry(subpath, name, "re-export", abs)
        }
      }
    } else {
      seenFiles.add(targetFile)
      yield* readEntry(subpath, path.basename(targetFile, ".ts"), "direct", targetFile)
    }
  }

  if (Record.has(manifest.exports, "./*") && (yield* fs.exists(srcDir))) {
    const ignored = IgnoreFile.gitignore("**/internal/**\n**/*.d.ts\n**/index.ts")
    const files = Array.sort(yield* fs.glob(PathFilter.restrict("**/*.ts", ignored), { root: srcDir }), Order.String)
    for (const rel of files) {
      const abs = path.resolve(srcDir, rel)
      if (!seenFiles.has(abs)) {
        const withoutExt = String.replace(rel, /\.ts$/, "")
        yield* readEntry(`${manifest.name}/${withoutExt}`, path.basename(withoutExt), "direct", abs)
      }
    }
  }

  const bySpec = Order.combine(
    Order.mapInput(Order.String, (entry: ExportEntry) => entry.subpath),
    Order.mapInput(Order.String, (entry: ExportEntry) => entry.name)
  )
  return {
    name: manifest.name,
    version: manifest.version,
    total: entries.length,
    entries: Array.sort(entries, bySpec)
  } satisfies PackageReport
})

const renderMarkdown = (reports: ReadonlyArray<PackageReport>): string =>
  Array.join(
    Array.flatMap(reports, (report) => [
      `## \`${report.name}@${report.version}\` (${report.total} exports)`,
      "",
      "| Subpath | Export | Kind | Stability | Summary |",
      "| --- | --- | --- | --- | --- |",
      ...Array.map(
        report.entries,
        (entry) =>
          `| \`${entry.subpath}\` | \`${entry.name}\` | ${entry.kind} | ${entry.stability} | ${String.replace(entry.summary, /\|/g, "\\|")} |`
      ),
      ""
    ]),
    "\n"
  )

const cli = Command.make(
  "pkg-exports",
  {
    packages: Argument.String("package").pipe(
      Argument.withDescription("Package directories to inspect (defaults to repos/effect/packages/effect)"),
      Argument.variadic()
    ),
    json: Flag.Boolean("json").pipe(Flag.withDescription("Print machine-readable JSON"), Flag.withDefault(false)),
    check: Flag.Path("check").pipe(
      Flag.withDescription("Verify every export appears in a markdown file"),
      Flag.optional
    ),
    strictRows: Flag.Boolean("strict-rows").pipe(
      Flag.withDescription("With --check, require each export in its own markdown table cell"),
      Flag.withDefault(false)
    )
  },
  Effect.fnUntraced(function* ({ check, json, packages, strictRows }) {
    const fs = yield* FileSystem.FileSystem
    const dirs = Array.isReadonlyArrayNonEmpty(packages) ? packages : DEFAULT_PACKAGES
    const reports = yield* Effect.forEach(dirs, (dir) => collectPackage(dir))
    if (Option.isSome(check)) {
      const content = yield* fs.readFileString(check.value)
      const all = Array.flatten(Array.map(reports, (report) => report.entries))
      const missing = Array.filter(all, (entry) =>
        strictRows
          ? !String.includes(content, `| \`${entry.name}\` |`) && !String.includes(content, `| \`${entry.spec}\` |`)
          : !String.includes(content, `\`${entry.name}\``) && !String.includes(content, `\`${entry.spec}\``)
      )
      if (Array.isReadonlyArrayNonEmpty(missing)) {
        const list = Array.join(
          Array.map(missing, (entry) => `  - ${entry.spec}`),
          "\n"
        )
        return yield* new ExportCheckError({ message: `Missing ${missing.length} of ${all.length} exports:\n${list}` })
      }
      return yield* Console.log(`OK: all ${all.length} exports covered in ${check.value}`)
    }
    return yield* Console.log(json ? Formatter.formatJson(reports) : renderMarkdown(reports))
  })
).pipe(Command.withDescription("List public exports of any installed TypeScript package."))

Command.run(cli, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

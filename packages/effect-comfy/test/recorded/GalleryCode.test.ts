/**
 * Every template of ComfyUI's gallery that the editor converts to the API
 * format, written as code by `GraphCodegen` over the node module `NodeCodegen`
 * writes for the recording's classes: the code compiles, the repository's
 * formatter leaves it as it is, and it builds the template again, up to the
 * nodes' ids.
 *
 * The report, `__snapshots__/gallery-code-<version>.txt`, has a line per
 * template: its nodes, and each one written with `graph.node` and why, or why
 * there is no code. A change to what the generator checks shows up there,
 * template by template, so it is reviewed rather than missed; `vitest -u`
 * writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, FileSystem, Layer, Option, Path, Record, Result, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import { canonical, titleOf } from "../graph/canonical.ts"
import * as Recording from "./Recording.ts"

const decodeWorkflow = Schema.decodeUnknownOption(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

const decodeBuilt = Schema.decodeUnknownEffect(
  Schema.Struct({ workflow: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })
)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// A node the editor gives no title gets its class's from `Graph.build`: the
// class's own title when the code adds it with `add`, its name when with
// `graph.node`. Given that title, the code gives it the same.
const titled = (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Record<string, ApiWorkflow.ApiNode> =>
  Record.map(workflow, (node) =>
    titleOf(node) !== undefined
      ? node
      : {
          ...node,
          _meta: {
            title: Option.match(Record.get(specs, node.class_type), {
              onNone: () => node.class_type,
              onSome: (spec) => spec.displayName
            })
          }
        }
  )

// Runs a tool from the repository's node_modules in `cwd`, for its exit code
// and what it printed.
const run = Effect.fnUntraced(function* (tool: string, args: ReadonlyArray<string>, cwd: string) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* Effect.orDie(path.fromFileUrl(new URL("../../../../", import.meta.url)))
  const handle = yield* spawner.spawn(
    ChildProcess.make(path.join(root, "node_modules", ".bin", tool), args, { cwd, forceKillAfter: "5 seconds" })
  )
  const output = yield* Stream.mkString(Stream.decodeText(handle.all))
  const exitCode = yield* handle.exitCode
  return { exitCode, output }
}, Effect.scoped)

interface Written {
  readonly name: string
  readonly file: string
  readonly workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>
}

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `ComfyUI ${version} gallery as code`,
    (it) => {
      it.effect(
        "writes every template the editor converts as code that compiles, is formatted and builds it again",
        ({ expect }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const recording = yield* Recording.Recording
            const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
            const specs = NodeSpec.fromObjectInfo(objectInfo)
            const root = yield* Effect.orDie(path.fromFileUrl(new URL("../../../../", import.meta.url)))
            const graph = yield* Effect.orDie(path.fromFileUrl(new URL("../../src/graph/index.ts", import.meta.url)))

            // The modules, as a user's project holds them: the node module,
            // and beside it the templates' code, which imports it.
            const directory = yield* fs.makeTempDirectoryScoped()
            const code = path.join(directory, "code")
            yield* fs.makeDirectory(code)
            yield* fs.writeFileString(path.join(directory, "package.json"), '{ "type": "module" }')
            yield* fs.writeFileString(
              path.join(directory, "tsconfig.json"),
              yield* encodeJson({
                extends: path.join(root, "tsconfig.base.json"),
                compilerOptions: {
                  composite: false,
                  declaration: false,
                  declarationMap: false,
                  incremental: false,
                  noEmit: true,
                  rootDir: "/",
                  allowImportingTsExtensions: true,
                  rewriteRelativeImportExtensions: false,
                  types: [],
                  plugins: []
                },
                include: ["code/*.ts"]
              })
            )
            yield* fs.writeFileString(
              path.join(directory, "nodes.ts"),
              NodeCodegen.generate(specs, { importFrom: graph }).source
            )

            const templates = yield* recording.templates
            const results = yield* Effect.forEach(templates, (template, index) =>
              Effect.gen(function* () {
                const { editor, name } = template
                if ("error" in editor) {
                  return Result.fail(`${name}: the editor refuses`)
                }
                const decoded = decodeWorkflow(editor.output)
                if (Option.isNone(decoded)) {
                  return Result.fail(`${name}: the editor's output has a node without a class`)
                }
                const workflow = titled(decoded.value, specs)
                const generated = yield* Effect.result(
                  GraphCodegen.generate(workflow, specs, { importFrom: graph, nodesFrom: "../nodes.ts" })
                )
                if (Result.isFailure(generated)) {
                  return Result.fail(`${name}: refused: ${generated.failure.message}`)
                }
                const { source, unchecked } = generated.success
                const file = path.join(code, `${index}.ts`)
                yield* fs.writeFileString(file, source)
                const nodes = `${Record.size(workflow)} node${Record.size(workflow) === 1 ? "" : "s"}`
                const notes = Array.map(unchecked, (node) => `${node.nodeId} ${node.classType} (${node.reason})`)
                const line = Array.isReadonlyArrayNonEmpty(notes)
                  ? `${name}: ${nodes}, ${notes.length} unchecked: ${Array.join(notes, "; ")}`
                  : `${name}: ${nodes}`
                return Result.succeed({
                  line,
                  unchecked: unchecked.length,
                  written: { name, file, workflow } satisfies Written
                })
              })
            )

            const written = Array.getSuccesses(results)
            const compiled = yield* run(
              "tsc",
              ["--project", path.join(directory, "tsconfig.json"), "--pretty", "false"],
              directory
            )
            assert.deepStrictEqual(compiled, { exitCode: 0, output: "" })
            const formatted = yield* run(
              "oxfmt",
              ["--config", path.join(root, ".oxfmtrc.json"), "--check", code],
              directory
            )
            assert.strictEqual(formatted.exitCode, 0, formatted.output)

            // Each module run, against the template it was written from.
            const differing = yield* Effect.filter(written, ({ written: { file, workflow } }) =>
              Effect.flatMap(path.toFileUrl(file), (url) =>
                Effect.promise((): Promise<unknown> => import(/* @vite-ignore */ url.href))
              ).pipe(
                Effect.flatMap((module) => decodeBuilt(module)),
                Effect.orDie,
                Effect.map((built) => !Equal.equals(canonical(built.workflow), canonical(workflow)))
              )
            )
            assert.deepStrictEqual(
              Array.map(differing, ({ written: { name } }) => name),
              []
            )

            const nodes = Array.reduce(written, 0, (sum, { written: { workflow } }) => sum + Record.size(workflow))
            const unchecked = Array.reduce(written, 0, (sum, { unchecked: count }) => sum + count)
            const report = Array.join(
              [
                `ComfyUI ${version}: ${templates.length} templates, ${written.length} written as code`,
                `nodes: ${nodes}, unchecked: ${unchecked}`,
                "",
                ...Array.map(results, (result) => (Result.isSuccess(result) ? result.success.line : result.failure)),
                ""
              ],
              "\n"
            )
            yield* Effect.promise(() =>
              expect(report).toMatchFileSnapshot(`./__snapshots__/gallery-code-${version}.txt`)
            )
          }),
        { timeout: 300_000 }
      )
    }
  )
}

/**
 * The live types as a user has them: TypeScript 7.1 compiles a project whose
 * `tsconfig.json` names this package as a content mapper.
 *
 * An unused `@ts-expect-error` here can mean that the computer was too busy for
 * the mapper to ask the fake what it has within five seconds.
 */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer, vi } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path, Schema, Stream, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import manifest from "../package.json" with { type: "json" }
import { ephemeralLoopbackServer } from "./nodeServer.ts"

// Compiling three times can take longer than a test of this package gets.
vi.setConfig({ testTimeout: 60_000 })

const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(Layer.merge(FetchHttpClient.layer, NodeServices.layer))
)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A project with one module, `src/main.ts`. */
interface Project {
  readonly url: string
  readonly main: string
  readonly compilerOptions: Readonly<Record<string, unknown>>
}

const compileOnce = Effect.fnUntraced(function* (project: Project) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url))
  const directory = yield* fs.makeTempDirectoryScoped()
  const write = Effect.fnUntraced(function* (file: string, text: string) {
    const target = path.join(directory, file)
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    yield* fs.writeFileString(target, text)
  })

  yield* write("src/main.ts", project.main)
  yield* write("package.json", yield* encodeJson({ type: "module" }))
  yield* write(
    "tsconfig.json",
    yield* encodeJson({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        lib: ["ES2022", "DOM"],
        module: "NodeNext",
        types: [],
        skipLibCheck: true,
        // The library from its source, which needs no build.
        customConditions: ["@effect-comfy/source"],
        allowImportingTsExtensions: true,
        ...project.compilerOptions
      },
      contentMappers: [{ package: manifest.name, options: { url: project.url } }],
      include: ["src"]
    })
  )
  // The mapper as our `package.json` declares it, but from its source too.
  const mapper = path.join(root, "apps", "cli", "src", "liveTypesMain.ts")
  const contentMapper = {
    ...manifest.typescript.contentMapper,
    exec: ["node", "--conditions=@effect-comfy/source", mapper]
  }
  yield* write(
    `node_modules/${manifest.name}/package.json`,
    yield* encodeJson({ name: manifest.name, version: manifest.version, typescript: { contentMapper } })
  )
  // Copied and not linked, since TypeScript has to ask the mapper about a file inside an installed package.
  yield* Effect.forEach(
    ["package.json", "live.comfy", "src"],
    (name) =>
      fs.copy(
        path.join(root, "packages", "effect-comfy", name),
        path.join(directory, "node_modules", "effect-comfy", name)
      ),
    { discard: true }
  )
  yield* fs.symlink(path.join(root, "node_modules", "effect"), path.join(directory, "node_modules", "effect"))

  const tsc = yield* spawner.spawn(
    ChildProcess.make(
      path.join(root, "node_modules", "typescript-7.1", "bin", "tsc"),
      ["--project", directory, "--runExternalCode", "--pretty", "false"],
      {
        env: { HOME: directory, COMFYUI_URL: undefined, COMFY_HOST_URL: undefined },
        extendEnv: true,
        forceKillAfter: "5 seconds"
      }
    )
  )
  return {
    errors: yield* Stream.mkString(Stream.decodeText(tsc.all)),
    exitCode: yield* tsc.exitCode,
    read: (file: string) => fs.readFileString(path.join(directory, file))
  }
})

// TypeScript 7.1 gives the mapper five seconds to start, or fails with this error. A busy computer can take longer.
const compile = (project: Project) =>
  Effect.repeat(compileOnce(project), { while: ({ errors }) => String.includes(errors, "error TS18069"), times: 2 })

const success = ChildProcessSpawner.ExitCode(0)

layer(Env, { timeout: "30 seconds" })("LiveTypes in TypeScript 7.1", (it) => {
  // Each of these two imports one entry point only. TypeScript refuses to add to
  // a module that nothing in the project imports, so the types have to import both.
  it.effect("checks a workflow's inputs against the running ComfyUI", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const comfy = yield* ComfyClient.ComfyClient
      const workflow = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
      yield* comfy("SaveWorkflow", { path: ComfySchema.WorkflowPath.make("portraits/fox.json"), workflow })
      const { errors, exitCode } = yield* compile({
        url: baseUrl.href,
        compilerOptions: { noEmit: true },
        main: `
import { SavedWorkflow } from "effect-comfy"

SavedWorkflow.make("txt2img.json", { prompt: "a fox in snow", "KSampler.steps": 30 })
// @ts-expect-error it has no input called that
SavedWorkflow.make("txt2img.json", { "KSampler.stepz": 30 })

// The files that this input takes are written for portraits/fox.json, and here as the type of its input.
SavedWorkflow.make("txt2img.json", { "Load Checkpoint.ckpt_name": "not-there-yet.safetensors" })
// @ts-expect-error it takes a file's name
SavedWorkflow.make("txt2img.json", { "Load Checkpoint.ckpt_name": 1 })
`
      })
      assert.strictEqual(errors, "")
      assert.strictEqual(exitCode, success)
    })
  )

  it.effect("knows the names of the running ComfyUI's models", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const { errors, exitCode } = yield* compile({
        url: baseUrl.href,
        compilerOptions: { noEmit: true },
        main: `
import type { ModelNames } from "effect-comfy/graph"

type Checkpoint = ModelNames["CheckpointLoaderSimple"]["ckpt_name"]
export const known: Checkpoint = "sd_xl_base_1.0.safetensors"
// @ts-expect-error the server has no such file
export const unknown: Checkpoint = "sd_xl_base_2.0.safetensors"
`
      })
      assert.strictEqual(errors, "")
      assert.strictEqual(exitCode, success)
    })
  )

  it.effect("compiles the same program when no ComfyUI is running", () =>
    Effect.gen(function* () {
      const { errors, exitCode } = yield* compile({
        url: "http://127.0.0.1:1",
        compilerOptions: { noEmit: true },
        main: `
import { SavedWorkflow } from "effect-comfy"

SavedWorkflow.make("txt2img.json", { prompt: "a fox in snow", "KSampler.steps": 30 })
`
      })
      assert.strictEqual(errors, "")
      assert.strictEqual(exitCode, success)
    })
  )

  it.effect("writes no name from the ComfyUI into a build's declaration files", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const { errors, exitCode, read } = yield* compile({
        url: baseUrl.href,
        compilerOptions: { declaration: true, emitDeclarationOnly: true, outDir: "dist", rootDir: "src" },
        // TypeScript spells out the type of `params`, with every input it knows and the models each takes.
        main: `
import { SavedWorkflow } from "effect-comfy"

export const params = SavedWorkflow.make("txt2img.json", { prompt: "a fox in snow" }).params
`
      })
      assert.strictEqual(errors, "")
      assert.strictEqual(exitCode, success)
      assert.strictEqual(
        yield* read("dist/main.d.ts"),
        "export declare const params: Readonly<Record<string, unknown>> | undefined;\n"
      )
    })
  )
})

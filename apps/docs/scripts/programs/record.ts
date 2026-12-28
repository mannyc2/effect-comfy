/** Runs a program as the page does, and keeps what it did. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Bun wants the text of a module at once
import { readFileSync } from "node:fs"
import { Array, Effect, FileSystem, Layer, Option, Schema, Stream } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { fileOf, forPage, setupOf } from "../../src/program/forPage.ts"
import { Beside, Output } from "../../src/program/Output.ts"
import { Module, partOf, play, Site } from "../../src/program/play.ts"

const modules = {
  platform: `${process.cwd()}/src/program/platform.ts`,
  tests: `${process.cwd()}/src/program/tests.ts`,
  browser: `${process.cwd()}/src/program/browser.ts`,
  server: `${process.cwd()}/src/program/server.ts`
}

Bun.plugin({
  name: "programs",
  setup: ({ onLoad }) => {
    onLoad({ filter: /\/samples\/programs\/.*\.ts$/ }, ({ path }) => ({
      contents: forPage(readFileSync(path, "utf8"), modules),
      loader: "ts"
    }))
  }
})

export const layerSite = Layer.effect(
  Site,
  Effect.map(FileSystem.FileSystem, (fs) => ({
    bytes: (address) =>
      fs.readFile(`.generated/public${address}`).pipe(
        // What is only copied there at the end of a build is still where it comes from.
        Effect.catch(() => fs.readFile(`public${address}`)),
        Effect.orDie
      )
  }))
)

export const record = Effect.fnUntraced(function* (folder: string, id: string) {
  const fs = yield* FileSystem.FileSystem
  const load = Effect.fnUntraced(function* (name: string) {
    const file = `${folder}/${name}.ts`
    const module = yield* Effect.promise(() => import(file))
    const program = yield* Schema.decodeUnknownEffect(Module)(module)
    const setup = setupOf(yield* fs.readFileString(file))
    return { setup, part: { ...partOf(program, setup.env), file: fileOf(name, setup) } }
  })
  const { part, setup } = yield* load(id)
  const beside = yield* Effect.forEach(setup.beside, (other) => load(other))
  const caller = yield* Effect.transposeOption(Option.map(setup.caller, (other) => load(other.id)))
  let taken = Option.none<ApiWorkflow.ApiWorkflow>()
  let problem = Option.none<string>()
  const outputs = yield* Stream.runCollect(
    play({
      ...part,
      beside: Array.map(beside, (each) => each.part),
      caller: Option.getOrUndefined(Option.map(caller, (each) => each.part)),
      files: setup.files,
      away: setup.away,
      visit: Option.getOrUndefined(
        Option.orElse(setup.visit, () => Option.flatMap(caller, (each) => each.setup.visit))
      ),
      stop: Option.getOrUndefined(setup.stop),
      hasTalk: Option.isSome(setup.talk),
      onTaken: (workflow) => {
        taken = Option.some(workflow)
      },
      onFailed: (text) => {
        problem = Option.some(text)
      }
    })
  )
  return { outputs, taken, problem }
})

const readWorkflow = Schema.decodeUnknownOption(Schema.fromJsonString(ApiWorkflow.ApiWorkflow))

/** The workflow that a program is about: the last that it has run, or else one that it prints, or that it reads. */
export const workflowOf = (
  outputs: ReadonlyArray<Output>,
  taken: Option.Option<ApiWorkflow.ApiWorkflow>,
  files: ReadonlyArray<Beside>
): Option.Option<ApiWorkflow.ApiWorkflow> =>
  Option.firstSomeOf([
    taken,
    Array.findLast(outputs, (output) => (Output.guards.Printed(output) ? readWorkflow(output.text) : Option.none())),
    Array.findFirst(files, (file) => (Beside.guards.Code(file) ? readWorkflow(file.code.source) : Option.none()))
  ])

/** Runs a program as the page does, and keeps what it did. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Bun wants the text of a module at once
import { readFileSync } from "node:fs"
import { Array, Effect, FileSystem, Layer, Option, Schema, Stream } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import * as Comfy from "../../src/program/comfy.ts"
import { forPage, setupOf, wordsOf } from "../../src/program/forPage.ts"
import { Beside, Output } from "../../src/program/Output.ts"
import { Module, partOf, play } from "../../src/program/play.ts"

const modules = {
  platform: `${process.cwd()}/src/program/platform.ts`,
  tests: `${process.cwd()}/src/program/tests.ts`,
  browser: `${process.cwd()}/src/program/browser.ts`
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

export const layerShelf = Layer.effect(
  Comfy.Shelf,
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
    return { setup, part: partOf(program, setup.env) }
  })
  const { part, setup } = yield* load(id)
  const beside = yield* Effect.forEach(setup.beside, (other) => load(other))
  const caller = yield* Effect.transposeOption(Option.map(setup.caller, (other) => load(other)))
  let taken = Option.none<ApiWorkflow.Nodes>()
  const outputs = yield* Stream.runCollect(
    play({
      ...part,
      beside: Array.map(beside, (each) => each.part),
      caller: Option.getOrUndefined(Option.map(caller, (each) => each.part)),
      args: wordsOf(Option.getOrElse(setup.args, () => "")),
      files: setup.files,
      away: setup.away,
      visit: Option.getOrUndefined(Option.orElse(setup.visit, () => Option.flatMap(caller, (each) => each.setup.visit))),
      hasTalk: Option.isSome(setup.talk),
      onTaken: (workflow) => {
        taken = Option.some(workflow)
      }
    })
  )
  return { outputs, taken }
})

const readWorkflow = Schema.decodeUnknownOption(Schema.fromJsonString(ApiWorkflow.Nodes))

/** The workflow that a program is about: the last that it has run, or else one that it prints, or that it reads. */
export const workflowOf = (
  outputs: ReadonlyArray<Output>,
  taken: Option.Option<ApiWorkflow.Nodes>,
  files: ReadonlyArray<Beside>
): Option.Option<ApiWorkflow.Nodes> =>
  Option.firstSomeOf([
    taken,
    Array.findLast(outputs, (output) => (Output.guards.Printed(output) ? readWorkflow(output.text) : Option.none())),
    Array.findFirst(files, (file) => (Beside.guards.Code(file) ? readWorkflow(file.code.source) : Option.none()))
  ])

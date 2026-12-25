/** Runs the tests that the home page shows, and reads their code: `data/labs/cuts.json`. */
import { Effect, FileSystem, Stream } from "effect"
import { Drawn } from "../../src/lab/cuts/Drawn.ts"
import { run } from "../../src/lab/cuts/lab.ts"
import { publishData } from "../files.ts"
import { outdented } from "../outdented.ts"
import { TypeScript } from "../typescript.ts"

export const cuts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const { read } = yield* TypeScript
  const code = (name: string) =>
    Effect.flatMap(fs.readFileString(`samples/cut/${name}`), (source) => read(`cut/${name}`, source))
  const [test, library, plain] = yield* Effect.all([code("paint.test.ts"), code("paint.ts"), code("plain.ts")], {
    concurrency: "unbounded"
  })
  const tries = {
    library: yield* Stream.runCollect(run("library")),
    plain: yield* Stream.runCollect(run("plain"))
  }
  yield* publishData("labs/cuts", Drawn, { tries, test, programs: { library, plain: outdented(plain) } })
})

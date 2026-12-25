/** The picture that the home page draws at first, and the code beside it: `data/labs/poster.json`. */
import { Effect, FileSystem } from "effect"
import * as Draw from "../../src/export/draw.ts"
import { named } from "../../src/diagram/named.ts"
import { firstOf } from "../../src/lab/poster/choices.ts"
import { Drawn } from "../../src/lab/poster/Drawn.ts"
import { publishData } from "../files.ts"
import { outdented } from "../outdented.ts"
import { TypeScript } from "../typescript.ts"
import { galaxy } from "./galaxy.ts"

export const poster = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const { read } = yield* TypeScript
  const { draw, subject } = yield* galaxy
  const { scene } = yield* draw(firstOf(subject))
  const code = yield* read("picture/poster.ts", yield* fs.readFileString("samples/picture/poster.ts"))
  yield* publishData("labs/poster", Drawn, { subject, scene: named(scene), code: outdented(code) })
}).pipe(Effect.scoped, Effect.provide(Draw.layer))

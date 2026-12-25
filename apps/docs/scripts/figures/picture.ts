/** What the picture tool shows before anyone brings a workflow: `data/labs/picture.json`. */
import { Effect } from "effect"
import * as Draw from "../../src/export/draw.ts"
import { usual } from "../../src/export/Settings.ts"
import { Still } from "../../src/tools/picture/Subject.ts"
import { publishData } from "../files.ts"
import { galaxy } from "./galaxy.ts"

export const picturePage = Effect.gen(function* () {
  const { about, draw, subject } = yield* galaxy
  yield* publishData("labs/picture", Still, { subject, about, drawn: yield* draw(usual(subject.title, true)) })
}).pipe(Effect.scoped, Effect.provide(Draw.layer))

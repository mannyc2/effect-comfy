/**
 * Writes the files that are made of the skills in `skills/`: the module and the
 * notice of `effect-comfy/skills`, and the one skill for coding agents that holds
 * them all.
 *
 *   bun run skills:update
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Path, Record } from "effect"
import { allInOne, read, render } from "./modelSkills.ts"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(".")
  const models = yield* read(root)
  // A model that is gone takes its reference with it.
  yield* fs.remove(path.join(root, "skills", allInOne), { recursive: true, force: true })
  yield* Effect.forEach(
    Record.toEntries(render(models)),
    ([file, text]) =>
      Effect.andThen(
        fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }),
        fs.writeFileString(path.join(root, file), text)
      ),
    { discard: true }
  )
  yield* Console.log(`Wrote the files of ${models.length} skills.`)
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

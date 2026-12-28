/** What the picture tool shows before anyone brings a workflow: `data/labs/picture.json`. */
import { Array, Effect, FileSystem, Option, Predicate, Record, Schema, String } from "effect"
import { RpcTest } from "effect/rpc"
import { EditorWorkflow } from "effect-comfy/workflow"
import { Scene } from "effect-diagram"
import { Drawing } from "../../src/export/Drawing.ts"
import { usual } from "../../src/export/Settings.ts"
import { Still } from "../../src/tools/picture/Subject.ts"
import { publish, publishData } from "../files.ts"
import { nodeSpecs } from "../specs.ts"

const id = "galaxy-in-a-bottle"
const title = "Galaxy in a bottle"
/** Its result as large as the workflow makes it. The collection has a smaller copy, and a node says how large its picture is. */
const picture = `pictures/${id}.jpg`

const fromJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A drawing holds the bytes of the pictures in it. Here they are the page's own again, by their address. */
const addressed = (scene: Scene.Scene, href: string): Scene.Scene =>
  Scene.modify(scene, ({ marks }) => ({
    marks: Array.map(marks, (mark) =>
      Predicate.isTagged(mark, "Image") && String.startsWith(mark.href, "data:image/") ? { ...mark, href } : mark
    )
  }))

export const picturePage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const editor = yield* fromJson(yield* fs.readFileString(`workflows/${id}/workflow.json`))
  const bytes = yield* fs.readFile(`workflows/${id}/result.jpg`)
  yield* publish(picture, bytes)
  const href = `/${picture}`

  const drawer = yield* RpcTest.makeClient(Drawing)
  const classes = EditorWorkflow.classTypes(yield* EditorWorkflow.decode(editor))
  const all = (yield* nodeSpecs).specs
  const specs = Record.fromEntries(
    Array.getSomes(Array.map(classes, (name) => Option.map(Record.get(all, name), (spec) => [name, spec] as const)))
  )
  const about = yield* drawer.Read({ editor, specs })
  const { id: node } = yield* Effect.fromOption(Array.last(about.ends))
  const drawn = yield* drawer.Draw({ editor, specs, shown: [{ node, bytes }], settings: usual(title, true) })
  yield* publishData("labs/picture", Still, {
    subject: { id, title, file: `${id}.json`, isResult: false, editor, pictures: [{ node, href }] },
    about,
    drawn: { ...drawn, scene: addressed(drawn.scene, href) }
  })
}).pipe(Effect.scoped)

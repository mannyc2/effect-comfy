/** The workflow of the site's own that is drawn on its pages before anyone brings one. */
import { Array, Effect, FileSystem, Record, Schema } from "effect"
import { RpcTest } from "effect/rpc"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Drawing } from "../../src/export/Drawing.ts"
import type { Settings } from "../../src/export/Settings.ts"
import { addressed } from "../../src/picture/addressed.ts"
import type { Subject } from "../../src/tools/picture/Subject.ts"
import { publish } from "../files.ts"
import { nodeSpecs } from "../specs.ts"

const id = "galaxy-in-a-bottle"
/** Its result as large as the workflow makes it. The collection has a smaller copy, and a node says how large its picture is. */
const picture = `pictures/${id}.jpg`

const fromJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

export const galaxy = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const editor = yield* fromJson(yield* fs.readFileString(`workflows/${id}/workflow.json`))
  const classes = new Set(EditorWorkflow.classTypes(yield* EditorWorkflow.decode(editor)))
  const definitions = Record.filter((yield* nodeSpecs).definitions, (_, name) => classes.has(name))
  const specs = NodeSpec.fromObjectInfo(definitions)
  const drawer = yield* RpcTest.makeClient(Drawing)
  const about = yield* drawer.Read({ editor, specs })
  const { id: node } = yield* Effect.fromOption(Array.last(about.ends))
  const bytes = yield* fs.readFile(`workflows/${id}/result.jpg`)
  yield* publish(picture, bytes)
  const href = `/${picture}`
  const subject: Subject = {
    id,
    title: "Galaxy in a bottle",
    file: `${id}.json`,
    isResult: false,
    editor,
    pictures: [{ node, href }],
    definitions
  }
  const draw = (settings: Settings) =>
    Effect.map(drawer.Draw({ editor, specs, shown: [{ node, bytes }], settings }), (drawn) => ({
      ...drawn,
      scene: addressed(drawn.scene, href)
    }))
  return { subject, about, draw }
})

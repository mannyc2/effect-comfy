/** The workflow that the home page draws at first, and the code beside it: `data/labs/poster.json`. */
import { Array, Effect, FileSystem, Option, Record, Schema } from "effect"
import { RpcTest } from "effect/rpc"
import { EditorWorkflow } from "effect-comfy/workflow"
import * as Draw from "../../src/export/draw.ts"
import { Drawing } from "../../src/export/Drawing.ts"
import { usual } from "../../src/export/Settings.ts"
import { Drawn } from "../../src/lab/poster/Drawn.ts"
import { addressed } from "../../src/lab/poster/addressed.ts"
import { named } from "../../src/diagram/named.ts"
import { publishData } from "../files.ts"
import { Gallery } from "../gallery.ts"
import { outdented } from "../outdented.ts"
import { nodeSpecs } from "../specs.ts"
import { TypeScript } from "../typescript.ts"

const template = "sdxl_simple_example"
const title = "Galaxy in a bottle"
const picture = "/pictures/bottle.webp"

const fromJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

export const poster = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const gallery = yield* Gallery
  const { read } = yield* TypeScript
  const editor = yield* fromJson(new TextDecoder().decode(yield* gallery.read(`${template}.json`)))
  const classes = EditorWorkflow.classTypes(yield* EditorWorkflow.decode(editor))
  const { specs: all } = yield* nodeSpecs
  const specs = Record.fromEntries(
    Array.getSomes(Array.map(classes, (name) => Option.map(Record.get(all, name), (spec) => [name, spec] as const)))
  )
  const drawer = yield* RpcTest.makeClient(Drawing)
  const { ends } = yield* drawer.Read({ editor, specs })
  const pictures = Array.map(Array.fromOption(Array.last(ends)), ({ id }) => ({ node: id, href: picture }))
  const bytes = yield* fs.readFile(`public${picture}`)
  const { scene } = yield* drawer.Draw({
    editor,
    specs,
    shown: Array.map(pictures, ({ node }) => ({ node, bytes })),
    settings: { ...usual(title, true), size: "og" }
  })
  const code = yield* read("picture/poster.ts", yield* fs.readFileString("samples/picture/poster.ts"))
  yield* publishData("labs/poster", Drawn, {
    subject: { title, editor, pictures },
    scene: named(addressed(scene, picture)),
    code: outdented(code)
  })
}).pipe(Effect.scoped, Effect.provide(Draw.layer))

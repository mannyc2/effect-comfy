import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, Schema } from "effect"
import { TemplateTools } from "effect-comfy/mcp"
import { NodeSpec, Template } from "effect-comfy/workflow"
import { fileNameOf, settingsOf, withSettings } from "../../src/take/file.ts"
import { functionNameOf } from "../../src/take/names.ts"
import { offersOf } from "../../src/take/offers.ts"
import { read } from "../../src/take/program.ts"
import { toolOf } from "../../src/take/tool.ts"
import { originalOf } from "./built.ts"
import { ids, pageOf } from "./data.ts"

const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const decodeSettings = Schema.decodeUnknownEffect(Template.Settings)

/** What the library makes of the file, as `mcp` does. */
const servedFrom = Effect.fnUntraced(function* (text: string, definitions: NodeSpec.ObjectInfo) {
  const file = yield* decodeFile(text)
  const extra = file["extra"]
  const settings = yield* decodeSettings(
    Predicate.hasProperty(extra, Template.settingsKey) ? extra[Template.settingsKey] : undefined
  )
  // The pictures that it reads are on nobody else's server.
  const specs = NodeSpec.fromObjectInfo(definitions)
  const uploading = Array.map(Record.values(settings.params ?? {}), ({ input }) => input)
  return { file, settings, specs, uploading }
})

describe("withSettings", () => {
  it.effect(
    "makes a file whose tool takes what is picked, by the names on the page, and nothing else",
    () =>
      Effect.gen(function* () {
        for (const id of yield* ids) {
          const { doc, recipe } = yield* pageOf(id)
          const { definitions, editor } = yield* originalOf(id)
          const program = yield* Effect.fromResult(read(doc.code.typescript))
          const offers = offersOf(doc, Option.some(program))
          const picked = Array.map(
            Array.filter(offers, ({ isFirst, role }) => isFirst || role !== undefined),
            (offer) => ({ offer, name: offer.name })
          )
          const about = `${recipe.title}. ${recipe.summary}`
          const text = withSettings(editor, settingsOf(about, picked))
          assert.strictEqual(fileNameOf(functionNameOf(id)), `${id}.json`)
          const { settings, specs, file } = yield* servedFrom(text, definitions)
          const template = yield* Template.make(file as never, specs, settings)
          const described = Template.describe(template)
          const tool = toolOf(functionNameOf(id), about, picked)
          assert.strictEqual(described.description, tool.about)
          assert.deepStrictEqual(
            Record.keys(TemplateTools.fields(described)),
            Array.map(tool.takes, ({ name }) => name)
          )
        }
      }),
    300_000
  )
})

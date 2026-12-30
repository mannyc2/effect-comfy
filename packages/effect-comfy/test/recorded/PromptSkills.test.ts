/**
 * Which skill writes the prompts for every template of ComfyUI's gallery, by the models
 * that make its pictures.
 *
 * The report, `__snapshots__/prompt-skills-<version>.txt`, has a line per template with a
 * skill, and then every model that has none, so a change to the skills is reviewed
 * template by template; `vitest -u` writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Order, Record, Result, Schema } from "effect"
import * as Skills from "../../src/skills/index.ts"
import { ApiWorkflow, NodeSpec, Recipe } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const decodeNodes = Schema.decodeUnknownOption(ApiWorkflow.ApiWorkflow)

for (const version of Option.toArray(Array.last(Recording.recorded))) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `The prompt skills for ComfyUI ${version}`,
    (it) => {
      it.effect("are those of the models that make each template's pictures", ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const specs = NodeSpec.fromObjectInfo(
            yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
          )
          const read = Array.filterMap(yield* recording.templates, ({ editor, name }) =>
            Option.match("error" in editor ? Option.none() : decodeNodes(editor.output), {
              onNone: () => Result.failVoid,
              onSome: (ran) =>
                Result.succeed({
                  name,
                  models: Array.join(Recipe.make(ran, specs).models, ", "),
                  skill: Skills.forWorkflow(ran, { specs })
                })
            })
          )
          const [found, without] = Array.partition(read, ({ models, name, skill }) =>
            Option.match(skill, {
              onNone: () => Result.fail(models),
              onSome: ({ frontmatter }) => Result.succeed(`${name}: ${frontmatter.name} (${models})`)
            })
          )
          const report = Array.join(
            [
              `ComfyUI ${version}: ${found.length} of ${read.length} templates have a skill`,
              "",
              ...found,
              "",
              "Models without one, and in how many templates they are:",
              "",
              ...Array.map(
                Array.sort(
                  Record.toEntries(
                    Record.map(
                      Array.groupBy(without, (models) => models),
                      (each) => each.length
                    )
                  ),
                  Order.mapInput(Order.String, ([models]: readonly [string, number]) => models)
                ),
                ([models, count]) => `${models === "" ? "(none found)" : models}: ${count}`
              ),
              ""
            ],
            "\n"
          )
          yield* Effect.promise(() =>
            expect(report).toMatchFileSnapshot(`./__snapshots__/prompt-skills-${version}.txt`)
          )
        })
      )
    }
  )
}

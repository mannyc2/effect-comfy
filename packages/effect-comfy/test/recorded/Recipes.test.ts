/**
 * What `Recipe` says made the picture of every template of ComfyUI's gallery, from
 * what ComfyUI's own editor would have run.
 *
 * The report, `__snapshots__/recipes-<version>.txt`, has a line per template that has
 * a prompt, a model or a sampler, so a change to what is found is reviewed template by
 * template; `vitest -u` writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Result, Schema, String } from "effect"
import { ApiWorkflow, NodeSpec, Recipe } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const decodeNodes = Schema.decodeUnknownOption(ApiWorkflow.ApiWorkflow)

const passText = ({ cfg, denoise, guidance, sampler, scheduler, steps }: Recipe.Pass) =>
  Array.join(
    Array.map([steps, cfg, guidance, sampler, scheduler, denoise], (value) => `${value ?? "-"}`),
    "/"
  )

const promptText = (prompt: string) => {
  const line = String.replaceAll(prompt, /\s+/g, " ")
  return line.length > 40 ? `${String.takeLeft(line, 37)}...` : line
}

const line = ({ loras, models, passes, prompt, seed }: Recipe.Recipe): Option.Option<string> => {
  const parts = [
    ...(prompt === undefined ? [] : [`"${promptText(prompt)}"`]),
    ...(models.length > 0 ? [`models ${Array.join(models, ", ")}`] : []),
    ...(loras.length > 0
      ? [
          `loras ${Array.join(
            Array.map(loras, ({ name, strength }) => `${name}:${strength ?? "-"}`),
            ", "
          )}`
        ]
      : []),
    ...(passes.length > 0
      ? [
          `passes ${Array.join(
            Array.map(passes, (pass) => passText(pass)),
            " > "
          )}`
        ]
      : []),
    ...(seed === undefined ? [] : [`seed ${seed}`])
  ]
  return parts.length === 0 ? Option.none() : Option.some(Array.join(parts, "; "))
}

const newest = Array.last(Recording.recorded)

for (const version of Option.toArray(newest)) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `Recipes of ComfyUI ${version}`,
    (it) => {
      it.effect("tells what made the picture of each template, as far as it can", ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const specs = NodeSpec.fromObjectInfo(
            yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
          )
          const read = Array.filterMap(yield* recording.templates, ({ editor, name }) =>
            Option.match("error" in editor ? Option.none() : decodeNodes(editor.output), {
              onNone: () => Result.failVoid,
              onSome: (ran) => Result.succeed({ name, recipe: Recipe.make(ran, specs) })
            })
          )
          const count = (get: (recipe: Recipe.Recipe) => unknown) =>
            Array.countBy(read, ({ recipe }) => Predicate.isNotUndefined(get(recipe)))
          const report = Array.join(
            [
              `ComfyUI ${version}: ${read.length} templates that run`,
              `with a prompt: ${count(({ prompt }) => prompt)}`,
              `with a model: ${count(({ models }) => models[0])}`,
              `with a sampler: ${count(({ passes }) => passes[0])}`,
              "",
              ...Array.getSomes(
                Array.map(read, ({ name, recipe }) => Option.map(line(recipe), (text) => `${name}: ${text}`))
              ),
              ""
            ],
            "\n"
          )
          assert.isAbove(read.length, 0)
          yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/recipes-${version}.txt`))
        })
      )
    }
  )
}

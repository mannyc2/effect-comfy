/**
 * `ApiWorkflow.diff` on every template of the gallery, and what its tests
 * share: a workflow renumbered, and reading a result.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Record, Result, Schema } from "effect"
import * as ApiGraph from "../../src/internal/apiGraph.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import * as Recording from "../recorded/Recording.ts"

type Workflow = Record<string, ApiWorkflow.ApiNode>

export const ok = <A, E>(result: Result.Result<A, E>): A =>
  Result.getOrElse(result, (error) => assert.fail(`expected a success, got ${String(error)}`))

// The workflow with each node under the id `rename` gives it, its links
// renamed too, in the reverse order: ids that are no integers keep the order
// they are written in.
export const renumber = (workflow: ApiWorkflow.Nodes, rename: (id: string) => string): Workflow =>
  Record.fromEntries(
    Array.reverse(
      Array.map(
        Record.toEntries(workflow),
        ([id, each]) =>
          [
            rename(id),
            {
              ...each,
              inputs: Record.map(each.inputs, (value) =>
                ApiGraph.isLink(value) ? [rename(value[0]), value[1]] : value
              )
            }
          ] as const
      )
    )
  )

export const renamed = (id: string) => `n${id}`

export const isUnchanged = (changes: ApiWorkflow.Diff) =>
  changes.changed.length === 0 && changes.added.length === 0 && changes.removed.length === 0

/**
 * The editor's conversion of every template of the gallery, against a copy
 * renumbered, and against copies renumbered with one value changed: one for
 * each node with a number among its inputs.
 * Each of `shards` files tests its share of them, so that they run at once.
 */
export const shards = 4

export const describeShard = (shard: number) => {
  for (const version of Recording.recorded) {
    layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
      `ApiWorkflow.diff on ComfyUI ${version}'s gallery, part ${shard + 1} of ${shards}`,
      (gallery) => {
        gallery.effect(
          "pairs every node of a renumbered template, and finds one value changed in it as that one change",
          () =>
            Effect.gen(function* () {
              const recording = yield* Recording.Recording
              const templates = yield* recording.templates
              // Some templates use custom nodes, which a clean editor writes
              // without a class.
              const workflows = Array.filterMap(templates, (template) =>
                "output" in template.editor
                  ? Result.mapBoth(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(template.editor.output), {
                      onFailure: () => undefined,
                      onSuccess: (workflow) => ({ name: template.name, workflow })
                    })
                  : Result.failVoid
              )
              assert.isAbove(workflows.length, 100)
              const share = Array.filter(workflows, (_, index) => index % shards === shard)
              for (const { name, workflow } of share) {
                assert.deepStrictEqual(
                  ApiWorkflow.diff(workflow, workflow).paired,
                  Array.map(Record.keys(workflow), (id) => ({ before: id, after: id }))
                )
                const renumbered = ApiWorkflow.diff(
                  workflow,
                  renumber(workflow, (id) => renamed(id))
                )
                assert.isTrue(isUnchanged(renumbered), name)
                assert.strictEqual(renumbered.paired.length, Record.size(workflow))
                // The first number input of each node that has one, changed to
                // one it cannot equal.
                const numbers = Array.filterMap(Record.toEntries(workflow), ([id, each]) =>
                  Result.fromOption(
                    Array.findFirst(Record.toEntries(each.inputs), ([input, value]) =>
                      Predicate.isNumber(value)
                        ? Option.some({ id, classType: each.class_type, input, value, next: value === 0 ? 1 : -value })
                        : Option.none()
                    ),
                    () => undefined
                  )
                )
                for (const { id, classType, input, value, next } of numbers) {
                  const changed = ok(ApiWorkflow.patch(workflow, { [id]: { inputs: { [input]: next } } }))
                  assert.deepStrictEqual(
                    ApiWorkflow.diff(
                      workflow,
                      renumber(changed, (each) => renamed(each))
                    ).changed,
                    [{ before: id, after: renamed(id), classType, inputs: [{ input, before: value, after: next }] }],
                    `${name}: ${id}.${input}`
                  )
                }
              }
            }),
          { timeout: 120_000 }
        )
      }
    )
  }
}

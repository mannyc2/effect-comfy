/** What the editor rewrites in a text as it queues, and what is refused because only the editor can fill it in. */
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { WorkflowProblem } from "../../../src/workflow/index.ts"
import { classOf } from "../../classes.ts"
import { problemsOf, samples, sent, workflowOf } from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

describe("A prompt", () => {
  it.effect.each<readonly [what: string, saved: string, sends: string]>([
    ["comments go, to the end of the line or of the block", "a dog // or cat\n/* note */ here", "a dog \n here"],
    ["a choice of one option is that option", "{red} cat", "red cat"],
    ["a choice of options that are the same is one of them", "{a|a}{||}", "a"],
    ["an escaped brace is a brace", "\\{x\\}", "{x}"],
    ["a text is unescaped once", "\\\\\\{", "\\\\{"],
    ["an option is unescaped before the text it is in is", "{\\\\\\{}", "\\{"],
    ["and once more for each choice around it", "x {{\\\\\\|}} y", "x | y"]
  ])("is sent as the editor rewrites it: %s", ([, saved, text]) =>
    Effect.gen(function* () {
      const api = yield* sent(workflowOf({ 1: { type: "CLIPTextEncode", values: [saved] } }))
      assert.deepStrictEqual(api["1"], { text })
    })
  )
})

describe("A filename prefix", () => {
  it.effect.each<readonly [what: string, classType: string, prefix: string]>([
    ["with a pattern that ComfyUI fills in", "SaveImage", "renders/%year%-%width%"],
    ["of a class that the editor fills none in for", "SaveText", "%date:yyyy%/%KSampler.seed%"]
  ])("is sent as it is: %s", ([, classType, prefix]) =>
    Effect.gen(function* () {
      const specs = {
        ...(yield* samples),
        SaveText: yield* classOf("SaveText", { filename_prefix: ["STRING", { default: "text" }] })
      }
      const api = yield* sent(workflowOf({ 1: { type: classType, values: [prefix] } }), specs)
      assert.deepStrictEqual(api["1"], { filename_prefix: prefix })
    })
  )

  it.effect.each<readonly [what: string, prefix: string, pattern: string]>([
    ["the value of a node's widget", "%KSampler.seed%/img", "%Node.widget%"],
    ["the date, in a format with dots too", "%date:yyyy.MM%/img", "%date:…%"]
  ])("is refused when the editor would fill in %s", ([, prefix, pattern]) =>
    Effect.gen(function* () {
      const workflow = workflowOf({
        1: { type: "KSampler", values: [7, "fixed", 20, 8, "euler", "normal", 1] },
        2: { type: "SaveImage", values: [prefix] }
      })
      assert.deepStrictEqual(yield* problemsOf(workflow), [
        Problem.cases.QueueTimeValue.make({
          nodeId: "2",
          classType: "SaveImage",
          input: "filename_prefix",
          reason: `the editor fills in ${pattern} patterns here when it queues; write the prefix it should send`
        })
      ])
    })
  )
})

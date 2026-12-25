import { layer } from "@effect/vitest"
import { Effect, String } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import type { Node } from "../../src/data/Doc.ts"
import { Statement } from "../../src/viewer/Statements.ts"
import { button, open } from "../ui/page.ts"

const node: Node = {
  id: "6",
  title: "Prompt",
  classType: "CLIPTextEncode",
  kind: "Node",
  type: "CONDITIONING",
  header: "",
  body: "",
  box: { x: 0, y: 0, width: 1, height: 1 },
  inputs: [],
  outputs: [],
  runs: true
}

/** A prompt of so many letters. The page keeps the input whose text is shown whole. */
const written = (letters: number) =>
  open("", (h, { say, set, value }) =>
    Statement(
      h,
      { node: "6", from: 0, to: 0 },
      [[{ text: "text: " }, { kind: "s", text: String.repeat("a", letters), input: "text" }]],
      { node },
      "none",
      undefined,
      undefined,
      "none",
      "",
      "",
      `${value}`,
      {
        onPick: () => say("picked"),
        onPoint: () => say("pointed"),
        onLeave: say("left"),
        onStepOut: () => say("out"),
        onFold: ({ key }) => set(value === "" ? key : "")
      },
      undefined,
      undefined,
      undefined
    )
  )
const folded = Locator.className("is-folded")

layer(TestHost.layer(), { buildPerTest: true })("a long text in the code", (it) => {
  it.effect("is folded until someone wants all of it", () =>
    Effect.gen(function* () {
      const play = yield* written(65_375)
      yield* play.expect(folded).toExist()
      yield* play.expect(button(/^Show all/)).toHaveText("Show all 65,375 letters")
      yield* play.click(button(/^Show all/))
      yield* play.expect(folded).toBeAbsent()
      yield* play.click(button("Show less of it"))
      yield* play.expect(folded).toExist()
    })
  )

  it.effect("is not one of a few lines", () =>
    Effect.gen(function* () {
      const play = yield* written(400)
      yield* play.expect(folded).toBeAbsent()
      yield* play.expect(button(/^Show all/)).toBeAbsent()
    })
  )
})

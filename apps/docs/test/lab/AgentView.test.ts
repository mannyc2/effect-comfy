import { assert, layer } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { Scene } from "effect-diagram"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import type { Code } from "../../src/data/Doc.ts"
import { AgentNoDeps } from "../../src/lab/agent/Agent.ts"
import type { Drawn, Form } from "../../src/lab/agent/Drawn.ts"
import { RunAgent } from "../../src/lab/agent/RunAgent.ts"
import { Seen } from "../../src/lab/agent/Seen.ts"
import { type Param, params } from "../../src/lab/agent/wishes.ts"
import { button } from "../ui/page.ts"

const { Answered, Called, Stepped } = Seen.cases

const form: Form = {
  width: 100,
  height: 100,
  card: { x: 0, y: 0, width: 40, height: 40 },
  made: { x: 50, y: 0, width: 40, height: 40 },
  wires: Scene.empty(100, 100),
  nodes: []
}
const prompt = "a ringed planet over the mountains, starry night"
const picture = { href: "/planet.png", width: 832, height: 1216 }
const drawn: Drawn = {
  wide: form,
  narrow: form,
  seen: [
    Called.make({ tool: "paint", sent: { prompt, width: 832, height: 1216 } }),
    Stepped.make({ step: 20, of: 20 }),
    Answered.make({ picture })
  ]
}
const code: Code = {
  source: "",
  lines: Array.map(params, (param) => [
    { text: "  " },
    { text: param },
    { text: ": " },
    { text: `"Prompt.${param}"` },
    { text: "," }
  ])
}

const wide = (locator: Locator.Locator) => Locator.inside(Locator.className("is-wide"), locator)
const values = wide(Locator.className("agent-tool-value"))
const view = (name: string) => button(name)
const mine = Locator.inside(Locator.className("agent-views"), Locator.attr("class", "agent-code"))

/** Someone looks at the agent's call. What they ask for is written down. */
const opened = Effect.gen(function* () {
  const asked: Array<ReadonlyArray<Param>> = []
  const play = yield* HtmlPlay.make(
    AgentNoDeps.pipe(
      Component.provide(
        RunAgent.toLayer(({ picked }) => {
          asked.push(picked)
          return Stream.make(Called.make({ tool: "paint", sent: { width: 640 } }), Answered.make({ picture }))
        })
      )
    ),
    { drawn, code }
  )
  return { play, asked }
})

layer(TestHost.layer(), { buildPerTest: true })("the agent's figure", (it) => {
  it.effect("shows what the call sets on the tool itself, and the picture under the node that saves it", () =>
    Effect.gen(function* () {
      const { play } = yield* opened
      yield* play.expect(values).toHaveCount(3)
      assert.deepStrictEqual(
        Array.map(play.root.all(values), (each) => Locator.textOf(each)),
        [prompt, "832", "1216"]
      )
      yield* play.expect(wide(Locator.tag("img"))).toHaveAttribute("src", picture.href)
    })
  )

  it.effect("is as high with the code as with the questions, since there is room for all of the code in both", () =>
    Effect.gen(function* () {
      const { play } = yield* opened
      const room = Locator.className("agent-room")
      yield* play.expect(room).toHaveText(/steps/)
      yield* play.expect(room).toHaveAttribute("inert", "")
      yield* play.click(view("Code"))
      yield* play.expect(room).toHaveText(/steps/)
      yield* play.expect(mine).toHaveText(/width/)
      // The agent may not set the steps, so the code doesn't name them.
      assert.notMatch(Locator.textOf(play.root.get(mine)), /steps/)
      yield* play.click(view("Demo"))
      yield* play.expect(mine).toBeAbsent()
      yield* play.expect(button("Ask again")).toExist()
    })
  )

  it.effect("asks again with what the tool lets the agent set", () =>
    Effect.gen(function* () {
      const { asked, play } = yield* opened
      yield* play.click(wide(HtmlLocator.role("switch", { name: "steps" })))
      assert.deepStrictEqual(asked, [["prompt", "width", "height", "steps"]])
      yield* play.expect(values).toHaveText("640")
      yield* play.click(view("Code"))
      yield* play.expect(mine).toHaveText(/steps/)
    })
  )
})

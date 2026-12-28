import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"

import { Ask, Output, Reply } from "../../src/program/Output.ts"
import { talkOf } from "../../src/program/talking.ts"
import { lanesFor } from "../../src/program/talkScene.ts"

const { Answered, Asked, Cut, Ended, Joined, Queued, Started, Stepped, Stopped, Worked } = Output.cases
const server = "127.0.0.1:8188"
const [one, two] = ["1111-a", "2222-b"]

/** The program asks for a prompt to be run, and ComfyUI takes it. */
const runs = (at: number, call: number, prompt: string) => [
  Asked.make({ at, call, ask: Ask.cases.Run.make({ prompt }) }),
  Queued.make({ at: at + 1, server, prompt, picture: `/pictures/${prompt}.webp` }),
  Answered.make({ at: at + 2, call, reply: Reply.cases.Done.make({}) })
]
const finds = (at: number, call: number, prompt: string, isThere: boolean) => [
  Asked.make({ at, call, ask: Ask.cases.Find.make({ prompt }) }),
  Answered.make({ at: at + 1, call, reply: Reply.cases.Found.make({ isThere }) })
]
const looks = (at: number, call: number) => Asked.make({ at, call, ask: Ask.cases.Look.make({}) })
const sees = (at: number, call: number, running: ReadonlyArray<string>) =>
  Answered.make({ at, call, reply: Reply.cases.Queue.make({ running, waiting: [] }) })
const step = (at: number, prompt: string, value: number, isLost?: true) =>
  Stepped.make({ at, prompt, step: value, steps: 4, isLost })
const done = (at: number, prompt: string) => Worked.make({ at, server, prompt })

const said = (outputs: ReadonlyArray<Output>) =>
  Array.map(talkOf(outputs).lines, ({ asks, isAside, tells }) => `${isAside ? "* " : ""}${asks ?? ""} > ${tells ?? ""}`)
const staysOf = (outputs: ReadonlyArray<Output>) =>
  Array.map(talkOf(outputs).stays, ({ from, isDone, prompt, to }) => [prompt, from, to, isDone])

describe("what a program and ComfyUI say", () => {
  it("has a kill and the next start between what the one and the other program say", () => {
    const outputs = [
      ...runs(0, 1, one),
      step(10, one, 1),
      Stopped.make({ at: 20, by: "kill" }),
      step(30, one, 2, true),
      Started.make({ at: 40 }),
      ...finds(50, 2, one, true),
      step(60, one, 3),
      done(70, one)
    ]
    assert.deepStrictEqual(said(outputs), [
      "Run this as prompt 1111 > Queued",
      " > Step 1",
      "* It is killed > ",
      // ComfyUI goes on, and nobody hears it.
      " > Step 2",
      "* You start it again > ",
      "Do you have prompt 1111? > It’s done",
      " > Step 3, done"
    ])
    // It is one stay, from before the kill until after the start.
    assert.deepStrictEqual(staysOf(outputs), [[one, 0, 6, true]])
  })

  it("has a question for each prompt when the program looks for two at once", () => {
    const outputs = [
      ...runs(0, 1, one),
      ...runs(5, 2, two),
      Stopped.make({ at: 20, by: "kill" }),
      Started.make({ at: 40 }),
      looks(50, 3),
      looks(50, 4),
      sees(60, 3, [two]),
      ...finds(60, 5, one, true),
      sees(61, 4, [two]),
      // It was queued by the program that is gone, so this one doesn't hear of its end, and asks.
      Worked.make({ at: 100, server, prompt: two, isLost: true }),
      looks(101, 6),
      sees(110, 6, []),
      ...finds(110, 7, two, true),
      Ended.make({ at: 120 })
    ]
    assert.deepStrictEqual(Array.drop(said(outputs), 3), [
      "* You start it again > ",
      "Do you have prompt 1111? > It’s done",
      "Do you have prompt 2222? > It runs",
      " > Done",
      "Do you have prompt 2222? > It’s done"
    ])
    const lost = Array.filter(talkOf(outputs).lines, ({ isLost }) => isLost)
    assert.deepStrictEqual(
      Array.map(lost, ({ isOut }) => isOut),
      [false]
    )
  })

  it("leaves out what a program asks to get a picture that it knows to be there", () => {
    const outputs = [
      looks(0, 1),
      sees(5, 1, []),
      ...finds(5, 2, one, false),
      ...runs(10, 3, one),
      done(50, one),
      looks(51, 4),
      sees(60, 4, []),
      ...finds(60, 5, one, true),
      Ended.make({ at: 70 })
    ]
    assert.deepStrictEqual(said(outputs), [
      "Do you have prompt 1111? > No",
      "Run this as prompt 1111 > Queued",
      " > Done"
    ])
  })

  it("lets go of all prompts when ComfyUI starts again, and has the same one come back", () => {
    const outputs = [
      ...runs(0, 1, one),
      ...runs(5, 2, two),
      Cut.make({ at: 20, server, restarts: true }),
      Joined.make({ at: 30, server }),
      ...runs(40, 3, one),
      done(50, one)
    ]
    assert.deepStrictEqual(staysOf(outputs), [
      [one, 0, 1, false],
      [two, 1, 1, false],
      [one, 2, 3, true]
    ])
  })
})

describe("lanesFor", () => {
  it("has as many lanes as there are prompts at once", () => {
    const stays = [
      { from: 0, to: 4 },
      { from: 1, to: 6 },
      { from: 5, to: 8 },
      { from: 7, to: null },
      { from: 9, to: null }
    ]
    assert.deepStrictEqual(lanesFor(stays), [0, 1, 0, 1, 0])
  })
})

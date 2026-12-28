import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"

import { Ask, Output, Reply } from "../../src/program/Output.ts"
import { talkOf } from "../../src/program/talking.ts"
import { lanesFor } from "../../src/program/talkScene.ts"

const { Answered, Asked, Cut, Joined, Queued, Started, Stepped, Stopped, Worked } = Output.cases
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

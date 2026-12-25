import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"

import {
  forPage,
  keyOf,
  readTextMark,
  type Set,
  settingsIn,
  setupOf,
  shownLines,
  withoutNotes,
  wordsOf,
  written
} from "../../src/program/forPage.ts"
import { Module, partOf } from "../../src/program/play.ts"
import { suite } from "../../src/program/tests.ts"

const modules = { platform: "/page/platform.ts", tests: "/page/tests.ts", browser: "/page/browser.ts" }

const program = `// @args "a fox" --steps 12
// @file boat.json /data/files/boat.json
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Console,
  Effect
} from "effect"

// ---cut---
const asked = { text: "a \\"red\\" fox", steps: 20, denoise: 0.5 }

const main = Effect.gen(function* () {
  yield* Console.log(asked.text)
  yield* Console.error("done", asked.steps)
})
// ---cut-after---
main.pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
)
`

/** The module that `forPage` makes, with these in the place of what it imports. */
const moduleOf = (source: string, given: Record.ReadonlyRecord<string, unknown>) => {
  const inline = String.replaceAll(forPage(source, modules), /^import (?:\{[^}]*\}|.*) from "[^"]+"/gm, "")
  // oxlint-disable-next-line typescript/no-implied-eval -- the code of this file, whose imports lead nowhere
  const load = new Function(...Record.keys(given), String.replace(inline, "export const make =", "return"))
  return Schema.decodeEffect(Module)({ make: load(...Record.values(given)) })
}

/** What a program prints is kept here with its line. */
const recorder = () => {
  const said: Array<unknown> = []
  const print = (...all: ReadonlyArray<unknown>) => Effect.sync(() => void said.push(all))
  return { said, Console: { log: print, error: print } }
}

/** The program provides layers, and there are none here. */
const inPage = { ...Effect, provide: () => (each: unknown) => each }
const platform = { NodeServices: { layer: undefined }, NodeRuntime: { runMain: (each: unknown) => each } }

describe("the notes at the top of a program", () => {
  it("say how to run it", () => {
    const setup = setupOf(
      Array.join(
        [
          "// @name paint.ts",
          '// @args "a fox" --steps 12',
          "// @beside guides/share/host",
          "// @beside guides/share/other",
          "// @caller guides/share/paint",
          "// @open guides/share/workflow",
          "// @env COMFY_URL http://127.0.0.1:8189",
          "// @env GREETING hello you",
          "// @file boat.json /data/files/boat.json",
          "// @away 127.0.0.1:8188 0 1500",
          "// @away 127.0.0.1:8189 400",
          "// @graph",
          "// @talk",
          "// @queue",
          "// @route /api/picture",
          "// @page a red sailboat",
          "// @press Paint",
          "// @press 1500 Try again",
          'import { Effect } from "effect"',
          "// @env LATE a comment further down is a comment"
        ],
        "\n"
      )
    )
    assert.deepStrictEqual(setup, {
      name: Option.some("paint.ts"),
      args: Option.some('"a fox" --steps 12'),
      beside: ["guides/share/host", "guides/share/other"],
      caller: Option.some("guides/share/paint"),
      open: Option.some("guides/share/workflow"),
      env: { COMFY_URL: "http://127.0.0.1:8189", GREETING: "hello you" },
      files: [["boat.json", "/data/files/boat.json"]],
      away: [
        { host: "127.0.0.1:8188", from: 0, to: Option.some(1500) },
        { host: "127.0.0.1:8189", from: 400, to: Option.none() }
      ],
      hasGraph: true,
      talk: Option.some({ looks: false }),
      hasQueue: true,
      route: Option.some("/api/picture"),
      visit: Option.some({
        words: "a red sailboat",
        pause: 350,
        presses: [
          { button: "Paint", after: 0 },
          { button: "Try again", after: 1500 }
        ]
      })
    })
  })

  it("aren't for the reader or the compiler", () => {
    assert.isTrue(String.startsWith(withoutNotes(program), "import { NodeRuntime, NodeServices } from"))
    assert.strictEqual(withoutNotes("const a = 1\n// @args b"), "const a = 1\n// @args b")
  })
})

describe("wordsOf", () => {
  it("splits a command line as a shell does", () => {
    const lines: ReadonlyArray<readonly [line: string, words: ReadonlyArray<string>]> = [
      ["", []],
      ["  a   b ", ["a", "b"]],
      ['"a fox" --steps 12', ["a fox", "--steps", "12"]],
      ["'it is \"red\"' x", ['it is "red"', "x"]],
      ['"say \\"hi\\"" \\\\', ['say "hi"', "\\"]],
      ["a\\ b c", ["a b", "c"]],
      ["--prompt=\"a fox\"' at night'", ["--prompt=a fox at night"]],
      ['--negative "" --steps 4', ["--negative", "", "--steps", "4"]]
    ]
    for (const [line, words] of lines) {
      assert.deepStrictEqual(wordsOf(line), words, line)
    }
  })
})

const at = (source: string) =>
  Array.map(shownLines(String.split(source, "\n")), (line) => Option.getOrElse(line, () => "-"))

describe("the lines that are shown", () => {
  it("are those between the cuts, or all but the notes", () => {
    assert.deepStrictEqual(at("a\n// ---cut---\nb\nc\n// ---cut-after---\nd"), ["-", "-", 0, 1, "-", "-"])
    assert.deepStrictEqual(at("// @args x\na\nb"), ["-", 0, 1])
    assert.deepStrictEqual(at("a\nb\n// ---cut-after---\nc"), [0, 1, "-", "-"])
  })
})

describe("settingsIn", () => {
  it("finds the values that a program goes on with, whatever they are", () => {
    const shown = [
      '  text: "a \\"red\\" fox", clip',
      "  steps: 20, cfg: 6.5, seed: -1, denoise: 0.5,",
      '  "Positive Prompt.text": "a fox", "Loader.ckpt_name": "x"',
      '  sampler_name: "euler", width, height: size.height'
    ]
    const found = settingsIn(Array.join(shown, "\n"))
    assert.deepStrictEqual(
      Array.map(found, ({ line, value }) => [line, value]),
      [
        [0, 'a "red" fox'],
        [1, 20],
        [1, 6.5],
        [1, -1],
        [2, "a fox"]
      ]
    )
    for (const { column, line, value } of found) {
      const literal = written(value)
      assert.strictEqual(String.slice(shown[line] ?? "", column, column + literal.length), literal)
    }
  })
})

describe("forPage", () => {
  it("makes a module that makes the program, with each line in its place", () => {
    const made = String.split(forPage(program, modules), "\n")
    const lines = String.split(program, "\n")
    const changed = Array.getSomes(
      Array.map(made, (line, index) => (line === lines[index] ? Option.none() : Option.some([index, line] as const)))
    )
    assert.deepStrictEqual(changed, [
      [2, 'import { NodeRuntime, NodeServices } from "/page/platform.ts"'],
      [6, '} from "effect"; export const make = ($set) => {'],
      [9, 'const asked = { text: $set("0:22", "a \\"red\\" fox"), steps: $set("0:46", 20), denoise: 0.5 }'],
      [12, '  yield* Console.log({ "@line": 3 }, asked.text)'],
      [13, '  yield* Console.error({ "@line": 4 }, "done", asked.steps)'],
      [16, "const $main = main.pipe("],
      [21, "; return $main }"],
      [22, ""]
    ])
  })

  it.effect("runs with the values of whoever makes it, and each time anew", () =>
    Effect.gen(function* () {
      const { Console, said } = recorder()
      const module = yield* moduleOf(program, { Console, Effect: inPage, ...platform })
      const run = (set: Set) => partOf(module, {}, set).main
      yield* run((_, value) => value)
      yield* run((key) => (key === keyOf(0, 22) ? "a boat" : 8))
      assert.deepStrictEqual(said, [
        [{ "@line": 3 }, 'a "red" fox'],
        [{ "@line": 4 }, "done", 20],
        [{ "@line": 3 }, "a boat"],
        [{ "@line": 4 }, "done", 8]
      ])
    })
  )

  it.effect("asks for the values that a page offers to change, by the same keys", () =>
    Effect.gen(function* () {
      const { Console } = recorder()
      const module = yield* moduleOf(program, { Console, Effect: inPage, ...platform })
      const asked: Array<readonly [string, string | number]> = []
      yield* partOf(module, {}, (key, value) => {
        asked.push([key, value])
        return value
      }).main
      const lines = String.split(program, "\n")
      const shown = Array.getSomes(
        Array.map(shownLines(lines), (line, index) => Option.map(line, () => lines[index] ?? ""))
      )
      const offered = settingsIn(Array.join(shown, "\n"))
      assert.deepStrictEqual(
        asked,
        Array.map(offered, ({ column, line, value }) => [keyOf(line, column), value] as const)
      )
    })
  )

  it("puts the line before a path or a name, which the page's own files and tests take off", () => {
    const made = forPage(
      `import { NodeRuntime } from "@effect/platform-node"
yield* fs.writeFile(\`out/\${name}\`, bytes)
yield* Stream.run(bytes, fs.sink("fox.png"))
NodeRuntime.runMain(x)`,
      modules
    )
    assert.include(made, 'fs.writeFile("@line 1 " + `out/${name}`, bytes)')
    assert.include(made, 'fs.sink("@line 2 " + "fox.png")')
    assert.deepStrictEqual(readTextMark("@line 12 out/fox.png"), [12, "out/fox.png"])
    assert.deepStrictEqual(readTextMark("out/@line 1 fox.png"), [undefined, "out/@line 1 fox.png"])
  })

  it("leaves a file that others import as it is, but for what the page has in place of Node", () => {
    const file = 'import { NodeSocket } from "@effect/platform-node"\nexport const steps = { steps: 20 }\n'
    assert.strictEqual(
      forPage(file, modules),
      'import { NodeSocket } from "/page/platform.ts"\nexport const steps = { steps: 20 }\n'
    )
  })

  it("gives a file that keeps a runtime one for each run", () => {
    const file = `import {
  ManagedRuntime
} from "effect"
export const runtime = ManagedRuntime.make(Comfy)
`
    assert.strictEqual(
      forPage(file, modules),
      `import {
  ManagedRuntime
} from "effect"; import { managed as $managed } from "/page/platform.ts"
export const runtime = $managed(Comfy)
`
    )
  })

  it("makes a server of a file with a function for each method", () => {
    const file = `// @route /api/picture
import { runtime } from "./comfy.ts"
export const POST = () => runtime.runPromise(made)
export const GET = () => runtime.runPromise(kept)
`
    assert.strictEqual(
      forPage(file, modules),
      `// @route /api/picture
import { runtime } from "./comfy.ts"; import { serve as $serve } from "/page/platform.ts"; export const make = ($set) => {
const POST = () => runtime.runPromise(made)
const GET = () => runtime.runPromise(kept)

; return $serve("/api/picture", { POST, GET }) }
`
    )
  })

  it("gives the script of a page what a browser has, also when it imports nothing", () => {
    const file = `// @page a red sailboat
document.body.append(words)
`
    assert.strictEqual(
      forPage(file, modules),
      `; import { page as $page } from "/page/browser.ts"; export const make = ($set) => { const { document, fetch, URL, main: $main } = $page();// @page a red sailboat
document.body.append(words)

; return $main }
`
    )
  })

  it.effect("makes a program of a file of tests", () =>
    Effect.gen(function* () {
      const source = `import { assert, it } from "@effect/vitest"
import { Effect } from "effect"

it.effect("adds", () => Effect.sync(() => said.push("adds")))
it.live("waits", () => Effect.sync(() => said.push("waits")))
`
      assert.include(
        forPage(source, modules),
        'import { assert, suite } from "/page/tests.ts"\nimport { Effect } from "effect"; export const make = ($set) => { const { it, main: $main } = suite();'
      )
      const { said } = recorder()
      const module = yield* moduleOf(source, { Effect, suite, said })
      yield* partOf(module, {}, (_, value) => value).main
      assert.deepStrictEqual(said, ["adds", "waits"])
    })
  )
})

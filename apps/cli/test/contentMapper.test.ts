import { assert, describe, it } from "@effect/vitest"
import { Array, Bytes, Effect, Exit, Ref, Schema, String } from "effect"
import * as ContentMapper from "../src/internal/contentMapper.ts"
import { framed, start } from "./fakeTypeScript.ts"

// Shouts a file's text, as a mapper of its own would read a language of its own.
const shouting = ContentMapper.layer({
  diagnosticSource: "shout",
  options: Schema.Struct({ mark: Schema.optionalKey(Schema.String) }),
  openProject: ({ compilerOptions, options: { mark = "!" } }) =>
    Effect.succeed({
      identity: `mark ${mark}, strict ${compilerOptions["strict"] === true}`,
      watchedFiles: ["/project/shout.json"],
      transform: ({ content, fileName }) => Effect.succeed(`// ${fileName}\n${String.toUpperCase(content)}${mark}`)
    })
})

const open = (projectHandle: string, options?: unknown) => ({
  configFileName: "/project/tsconfig.json",
  projectHandle,
  options,
  compilerOptions: { strict: true }
})

const file = (projectHandle: string, content: string) => ({ fileName: "/project/a.shout", content, projectHandle })

describe("ContentMapper", () => {
  it.effect("introduces itself, then opens a project, gives code for its files and closes it", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      assert.deepStrictEqual(
        yield* typescript.request("initialize", { locale: "en", positionEncodings: ["utf-8", "utf-16"] }),
        { positionEncoding: "utf-16", diagnosticSource: "shout" }
      )
      assert.deepStrictEqual(yield* typescript.request("openProject", open("p1", { mark: "?" })), {
        configIdentity: "mark ?, strict true",
        watchedFiles: ["/project/shout.json"],
        optionDiagnostics: []
      })
      assert.deepStrictEqual(yield* typescript.request("transform", file("p1", "hi")), {
        text: "// /project/a.shout\nHI?",
        extension: ".ts"
      })
      assert.isNull(yield* typescript.request("closeProject", { projectHandle: "p1" }))
    })
  )

  it.effect("keeps the options of each open project apart", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      yield* typescript.request("openProject", open("p1", { mark: "?" }))
      yield* typescript.request("openProject", open("p2"))
      const text = (handle: string) => typescript.request("transform", file(handle, "hi"))
      assert.deepNestedInclude(yield* text("p1"), { text: "// /project/a.shout\nHI?" })
      assert.deepNestedInclude(yield* text("p2"), { text: "// /project/a.shout\nHI!" })
    })
  )

  it.effect("reads messages whose bytes come one at a time, or several messages at once", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      yield* typescript.request("openProject", open("p1"))
      // The fox is four bytes, which come apart.
      const message = yield* framed(2, "transform", file("p1", "é 🦊"))
      yield* typescript.send(Array.map(Array.fromIterable(message), (byte) => Uint8Array.of(byte)))
      assert.deepStrictEqual((yield* typescript.answer).result, {
        text: "// /project/a.shout\nÉ 🦊!",
        extension: ".ts"
      })
      const [third, fourth] = [
        yield* framed(3, "transform", file("p1", "a")),
        yield* framed(4, "transform", file("p1", "b"))
      ]
      yield* typescript.send([Bytes.concat([third, fourth])])
      const answered = [(yield* typescript.answer).id, (yield* typescript.answer).id]
      assert.sameMembers(answered, [3, 4])
    })
  )

  it.effect("reports each wrong option at its place, and gives such a project no code", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      assert.deepStrictEqual(yield* typescript.request("openProject", open("p1", { mark: 5, marks: "??" })), {
        configIdentity: "nothing",
        watchedFiles: [],
        optionDiagnostics: [
          { path: ["marks"], messageText: 'Unexpected key with value "??"', code: 1 },
          { path: ["mark"], messageText: "Expected string, got 5", code: 1 }
        ]
      })
      assert.deepNestedInclude(yield* typescript.request("transform", file("p1", "hi")), { text: "export {}\n" })
    })
  )

  it.effect("releases what a project holds when it closes, and what the rest hold when the mapper ends", () =>
    Effect.gen(function* () {
      const released = yield* Ref.make<ReadonlyArray<string>>([])
      const holding = ContentMapper.layer({
        diagnosticSource: "hold",
        options: Schema.Struct({ name: Schema.String }),
        openProject: ({ options: { name } }) =>
          Effect.as(
            Effect.addFinalizer(() => Ref.update(released, (names) => [...names, name])),
            { ...ContentMapper.nothing, identity: name }
          )
      })
      yield* Effect.scoped(
        Effect.gen(function* () {
          const typescript = yield* start(holding)
          yield* typescript.request("openProject", open("p1", { name: "first" }))
          yield* typescript.request("openProject", open("p2", { name: "second" }))
          yield* typescript.request("closeProject", { projectHandle: "p1" })
          assert.deepStrictEqual(yield* Ref.get(released), ["first"])
        })
      )
      assert.deepStrictEqual(yield* Ref.get(released), ["first", "second"])
    })
  )

  it.effect("ends once stdin does, so that it does not outlive a TypeScript that crashed", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      yield* typescript.request("openProject", open("p1"))
      assert.isTrue(Exit.hasInterrupts(yield* typescript.end))
    })
  )

  it.effect("answers what it cannot do with an error, and goes on", () =>
    Effect.gen(function* () {
      const typescript = yield* start(shouting)
      yield* typescript.send([yield* framed(1, "transform", file("never opened", "hi"))])
      assert.isDefined((yield* typescript.answer).error)
      yield* typescript.send([yield* framed(2, "formatDocument", {})])
      assert.include((yield* typescript.answer).error?.message, "formatDocument")
      yield* typescript.request("openProject", open("p1"))
      assert.isDefined(yield* typescript.request("transform", file("p1", "hi")))
    })
  )
})

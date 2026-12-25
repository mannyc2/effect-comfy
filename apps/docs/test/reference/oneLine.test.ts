import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { linesOf } from "../../src/engine/tokens.ts"
import { oneLine } from "../../scripts/reference/oneLine.ts"

/** A declaration in which the names that begin with `Note` are the library's own. */
const shape = (source: string) => ({
  source,
  lines: linesOf(
    source,
    Array.map(Array.fromIterable(String.matchAll(source, /\bNote\w*/g)), ({ 0: name, index = 0 }) => ({
      start: index,
      end: index + name.length,
      token: { to: `/reference/notes/Notes#${name}` }
    }))
  )
})

const textOf = (source: string) =>
  Array.join(
    Array.map(oneLine(shape(source)), ({ text }) => text),
    ""
  )

describe("a type on one line", () => {
  it("keeps what an object has of the library", () => {
    const source = `Save: (payload: {
  note: Note
  isDraft?: boolean
  options?: {
    color: string
    kind: NoteKind
  }
}) => Effect<
  Saved,
  | NoteTooLong
  | Offline
>`
    assert.strictEqual(
      textOf(source),
      "(payload: { note: Note; options?: { kind: NoteKind; \u{2026} }; \u{2026} }) => Effect<Saved, NoteTooLong | Offline>"
    )
    const names = Array.flatMap(oneLine(shape(source)), ({ text, to }) => (to === undefined ? [] : [text]))
    assert.deepStrictEqual(names, ["Note", "NoteKind", "NoteTooLong"])
  })

  it("leaves an object as it is that is short", () => {
    assert.strictEqual(textOf("limit: (options: { max: number }) => void"), "(options: { max: number }) => void")
  })

  it("has the call with all arguments of a function that has several", () => {
    assert.strictEqual(
      textOf(`tagged: {
  (
    tag: string
  ): (self: Note) => Note
  (self: Note, tag: string): Note
}`),
      "(self: Note, tag: string) => Note"
    )
  })
})

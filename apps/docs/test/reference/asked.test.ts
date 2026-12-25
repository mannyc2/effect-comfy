import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { answersTo, isAsked, kindsFor, namesFor } from "../../src/reference/asked.ts"
import type { Listed, Listing } from "../../src/reference/Data.ts"

const at = (name: string) => `/reference/client/${String.replace(name, ".", "#")}`

const listed = (name: string, more: Partial<Listed> = {}): Listed => ({
  to: at(name),
  name,
  kind: "function",
  from: "effect-comfy",
  since: "0.1.0",
  says: [],
  takes: [],
  gives: [],
  fails: [],
  needs: [],
  ...more
})

const listing: Listing = {
  exports: [
    listed("Files.save", { takes: [at("Notes.Note")], fails: [at("Files.Full")] }),
    listed("Notes.layer", { kind: "layer", gives: [at("Notes.Notes")], since: "0.2.0" }),
    listed("Notes.read", { gives: [at("Notes.Note")], needs: [at("Notes.Notes")] }),
    listed("Notes.write", { takes: [at("Notes.Note")], needs: [at("Notes.Notes")], fails: [at("Files.Full")] })
  ],
  names: { [at("Notes.Note")]: "Note", [at("Notes.Notes")]: "Notes", [at("Files.Full")]: "Full" }
}

const namesOf = (all: ReadonlyArray<Listed>) => Array.map(all, ({ name }) => name)

describe("a question", () => {
  it("is one as soon as something is chosen", () => {
    assert.isFalse(isAsked({}))
    assert.isFalse(isAsked({ find: "" }))
    assert.isTrue(isAsked({ takes: "Note" }))
  })

  it("finds by what the types say", () => {
    assert.deepStrictEqual(namesOf(answersTo(listing, { gives: "Notes" })), ["Notes.layer"])
    assert.deepStrictEqual(namesOf(answersTo(listing, { fails: "Full", needs: "Notes" })), ["Notes.write"])
    assert.deepStrictEqual(namesOf(answersTo(listing, { kind: "layer" })), ["Notes.layer"])
    assert.deepStrictEqual(namesOf(answersTo(listing, { since: "0.1.0", needs: "Notes" })), [
      "Notes.read",
      "Notes.write"
    ])
    assert.deepStrictEqual(answersTo(listing, { gives: "Full" }), [])
  })

  it("has the module of what is asked for first", () => {
    assert.deepStrictEqual(namesOf(answersTo(listing, { takes: "Note" })), ["Notes.write", "Files.save"])
  })

  it("has those whose type shows it before those that have it further in", () => {
    const [save, ...rest] = listing.exports
    const shown = { type: [{ text: "(note: " }, { text: "Note", to: at("Notes.Note") }, { text: ") => void" }] }
    const more = { ...listing, exports: [...rest, ...(save === undefined ? [] : [{ ...save, ...shown }])] }
    assert.deepStrictEqual(namesOf(answersTo(more, { takes: "Note" })), ["Files.save", "Notes.write"])
  })

  it("goes by the name when there is one", () => {
    assert.deepStrictEqual(namesOf(answersTo(listing, { find: "write" })), ["Notes.write"])
    assert.deepStrictEqual(namesOf(answersTo(listing, { find: "save", needs: "Notes" })), [])
  })

  it("offers only what still has answers, the most first", () => {
    assert.deepStrictEqual(namesFor(listing, {}, "needs"), [{ value: "Notes", count: 2 }])
    assert.deepStrictEqual(namesFor(listing, { fails: "Full" }, "takes"), [{ value: "Note", count: 2 }])
    assert.deepStrictEqual(namesFor(listing, { kind: "layer" }, "takes"), [])
    // What is chosen doesn't keep the others from being offered.
    assert.deepStrictEqual(kindsFor(listing, { kind: "layer" }), [
      { value: "function", count: 3 },
      { value: "layer", count: 1 }
    ])
  })
})

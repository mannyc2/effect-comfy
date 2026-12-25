import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Order, Predicate } from "effect"
import type { Line } from "../../src/data/Doc.ts"
import type { Channels, Names } from "../../src/reference/Data.ts"
import type { Entry } from "../../scripts/reference/exports.ts"
import { makeCatching, makeHandling } from "../../scripts/reference/handling.ts"
import { doubles, listingOf } from "../../scripts/reference/listing.ts"
import { textOf as markdownOf } from "../../scripts/reference/markdown/document.ts"
import { relationsOf, usersOf } from "../../scripts/reference/relations.ts"
import { makeTones } from "../../scripts/reference/tones.ts"
import * as Library from "./small.ts"
import { Small } from "./small.ts"

const effect = "https://effect.website/docs/v4/api/effect"
const at = {
  Note: "/reference/client/Notes#Note",
  Notes: "/reference/client/Notes#Notes",
  NoteNotFound: "/reference/client/NoteError#NoteNotFound",
  NoteLocked: "/reference/client/NoteError#NoteLocked",
  Files: "/reference/client/Shelf#Files",
  FileSystem: `${effect}/FileSystem#FileSystem`
}

const textOf = (line: Line) =>
  Array.join(
    Array.map(line, ({ text }) => text),
    ""
  )

/** The names in a type, with where each leads. */
const linksIn = (line: Line) => Array.flatMap(line, ({ text, to }) => (to === undefined ? [] : [[text, to] as const]))

/** The compiler gives a union in an order of its own. */
const sorted = ({ names, open }: Names) => ({ names: Array.sort(names, Order.String), open })

const linksOf = ({ docs }: Entry) =>
  Array.flatMap(docs.blocks, (block) =>
    Predicate.isTagged(block, "Paragraph")
      ? Array.flatMap(block.content, (each) => (Predicate.isTagged(each, "Link") ? [each.url] : []))
      : []
  )

const fieldsOf = ({ has }: Entry) =>
  Array.flatMap(has, ({ fields }) =>
    Array.map(fields, ({ checks, docs, name, optional, type }) => ({
      name,
      optional,
      type: textOf(type),
      checks,
      says: docs === undefined ? undefined : markdownOf(docs, { link: (to) => to })
    }))
  )

const channelsOf = ({ channels }: Entry): Channels => Option.getOrThrow(channels)

layer(Library.layer)("an export", (it) => {
  it.effect("of the library is there, unless it is internal", () =>
    Effect.gen(function* () {
      const { entries } = yield* Small
      assert.deepStrictEqual(
        Array.map(entries, ({ kind, name }) => [name, kind]),
        [
          ["Note", "model"],
          ["Notes", "service"],
          ["read", "function"],
          ["follow", "function"],
          ["parse", "function"],
          ["whenFree", "function"],
          ["words", "function"],
          ["layer", "layer"],
          ["layerMemory", "layer"],
          ["NoteNotFound", "error"],
          ["NoteLocked", "error"],
          ["Files", "reference"],
          ["Place", "type"],
          ["Look", "model"],
          ["unlessLocked", "function"],
          ["next", "function"]
        ]
      )
    })
  )

  it.effect("says what an effect gives, how it fails and what it needs", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const read = channelsOf(entry("Notes.read"))
      assert(Predicate.isTagged(read, "Effect"))
      assert.deepStrictEqual(linksIn(read.gives), [["Note", at.Note]])
      assert.deepStrictEqual(sorted(read.fails), { names: [at.NoteLocked, at.NoteNotFound], open: false })
      assert.deepStrictEqual(read.needs, { names: [at.Notes], open: false })
    })
  )

  it.effect("says the same of a stream and a result", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const follow = channelsOf(entry("Notes.follow"))
      assert(Predicate.isTagged(follow, "Stream"))
      assert.strictEqual(textOf(follow.gives), "string")
      assert.deepStrictEqual(follow.fails, { names: [at.NoteLocked], open: false })
      assert.deepStrictEqual(sorted(follow.needs), { names: [at.Notes, at.FileSystem], open: false })

      const parse = channelsOf(entry("Notes.parse"))
      assert(Predicate.isTagged(parse, "Result"))
      assert.deepStrictEqual(parse.fails, { names: [at.NoteNotFound], open: false })
      assert.deepStrictEqual(parse.needs, { names: [], open: false })
    })
  )

  it.effect("says which services a layer gives", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      assert.deepStrictEqual(channelsOf(entry("Notes.layer")), {
        _tag: "Layer",
        gives: { names: [at.Notes], open: false },
        fails: { names: [at.NoteLocked], open: false },
        needs: { names: [at.FileSystem], open: false }
      })
      assert.deepStrictEqual(channelsOf(entry("Notes.layerMemory")), {
        _tag: "Layer",
        gives: { names: [at.Notes], open: false },
        fails: { names: [], open: false },
        needs: { names: [], open: false }
      })
    })
  )

  it.effect("tells that a caller can add errors and services", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const { fails, needs } = channelsOf(entry("Notes.whenFree"))
      assert.deepStrictEqual(fails, { names: [at.NoteLocked], open: true })
      assert.deepStrictEqual(needs, { names: [at.Notes], open: true })
    })
  )

  it.effect("has what it gives when that is no effect", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const { channels, returns, takes } = entry("Notes.words")
      assert.isTrue(Option.isNone(channels))
      assert.strictEqual(textOf(Option.getOrThrow(returns)), "number")
      assert.deepStrictEqual(
        Array.map(takes, ({ fields, name, optional }) => ({
          name,
          optional,
          fields: Array.map(fields, (f) => f.name)
        })),
        [
          { name: "note", optional: undefined, fields: [] },
          { name: "options", optional: true, fields: ["from"] }
        ]
      )
    })
  )

  it.effect("for an effect and for a stream takes both, and gives what the first way does", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const unlessLocked = entry("Shelf.unlessLocked")
      assert(Predicate.isTagged(channelsOf(unlessLocked), "Effect"))
      assert.deepStrictEqual(
        Array.map(unlessLocked.takes, ({ name, type = [] }) => [name, textOf(type)]),
        [
          ["self", "Effect<A, E, R> | Stream<A, E, R>"],
          ["title", "string"]
        ]
      )
    })
  )

  it.effect("has the type and the value of an argument that says only what it is by default", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const { shape, takes } = entry("Shelf.next")
      assert.strictEqual(Option.getOrThrow(shape).source, "next: (last = 0) => number")
      assert.deepStrictEqual(
        Array.map(takes, ({ name, optional, type = [] }) => ({ name, optional, type: textOf(type) })),
        [{ name: "last", optional: true, type: "number" }]
      )
    })
  )

  it.effect("that can be one of several has each, also those that the source writes elsewhere", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const casesOf = (name: string) =>
        Array.map(entry(name).has, ({ fields, name: called }) => [called, Array.map(fields, (field) => field.name)])
      assert.deepStrictEqual(casesOf("Shelf.Place"), [
        ["Note", ["height"]],
        ["Drawer", []]
      ])
      assert.deepStrictEqual(casesOf("Shelf.Look"), [
        ["Plain", []],
        ["Framed", ["width"]]
      ])
    })
  )

  it.effect("has the names of its type lead to what they are", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const { lines, source } = Option.getOrThrow(entry("Notes.read").shape)
      assert.strictEqual(source, "read: (\n  name: string\n) => Effect<Note, NoteNotFound | NoteLocked, Notes>")
      assert.deepStrictEqual(
        Array.flatMap(lines, (line) => linksIn(line)),
        [
          ["Effect", `${effect}/Effect#Effect`],
          ["Note", at.Note],
          ["NoteNotFound", at.NoteNotFound],
          ["NoteLocked", at.NoteLocked],
          ["Notes", at.Notes]
        ]
      )
    })
  )

  it.effect("that is an error says that it is one of Schema's", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      const { lines, source } = Option.getOrThrow(entry("NoteError.NoteNotFound").shape)
      assert.strictEqual(
        source,
        'class NoteNotFound extends Schema.TaggedError {\n  _tag: "NoteNotFound"\n  title: string\n}'
      )
      assert.deepStrictEqual(
        Array.flatMap(lines, (line) => linksIn(line)),
        [["Schema.TaggedError", `${effect}/Schema#TaggedError`]]
      )
    })
  )

  it.effect("has the names in its comment lead there too", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      assert.deepStrictEqual(linksOf(entry("Notes.read")), [at.Note, at.Notes, at.NoteNotFound])
      assert.deepStrictEqual(linksOf(entry("NoteError.NoteLocked")), [`${effect}/Effect#retry`])
    })
  )

  it.effect("has no link for a case of its own, or for a word that seldom means the export called so", () =>
    Effect.gen(function* () {
      const { entry, modules, names } = yield* Small
      // Its case `Note` is not `Notes.Note`.
      assert.deepStrictEqual(linksOf(entry("Shelf.Place")), [at.Files])
      const linkIn = (name: string) => {
        const module = Option.getOrThrow(Array.findFirst(modules, (each) => each.name === name))
        return names.inComment(module)("Files")
      }
      assert.deepStrictEqual(linkIn("Shelf"), Option.some(at.Files))
      assert.deepStrictEqual(linkIn("Notes"), Option.none())
    })
  )

  it.effect("has the words and the checks of a schema's fields, and the words of a service's methods", () =>
    Effect.gen(function* () {
      const { entry } = yield* Small
      assert.deepStrictEqual(fieldsOf(entry("Notes.Note")), [
        {
          name: "name",
          optional: false,
          type: "string",
          checks: ["a value with a length of at least 1"],
          says: "What it is found by"
        },
        { name: "text", optional: false, type: "string", checks: undefined, says: undefined },
        { name: "isPinned", optional: true, type: "boolean", checks: undefined, says: undefined }
      ])
      assert.deepStrictEqual(fieldsOf(entry("Notes.Notes")), [
        {
          name: "get",
          optional: false,
          type: "(name: string) => Effect<Note, NoteNotFound>",
          checks: undefined,
          says: "The note of that name."
        },
        { name: "count", optional: false, type: "Effect<number>", checks: undefined, says: undefined }
      ])
      // One that is an effect by itself gives as much as one that has to be called.
      assert.deepStrictEqual(
        Array.flatMap(entry("Notes.Notes").has, ({ fields }) =>
          Array.map(fields, ({ channels }) => Predicate.isTagged(channels, "Effect"))
        ),
        [true, true]
      )
      assert.deepStrictEqual(fieldsOf(entry("NoteError.NoteLocked")), [
        { name: "title", optional: false, type: "string", checks: undefined, says: undefined },
        { name: "by", optional: true, type: "string", checks: undefined, says: undefined }
      ])
    })
  )
})

layer(Library.layer)("the whole library", (it) => {
  it.effect("knows who gives, takes, fails with and needs a name", () =>
    Effect.gen(function* () {
      const { entries, known } = yield* Small
      const users = usersOf(Array.map(entries, (entry) => ({ entry, relations: relationsOf(entry) })))
      const called = (places: ReadonlyArray<string>) => Array.map(places, (to) => known.named(to).name)
      assert.deepStrictEqual(called(users(at.NoteNotFound).fails), ["Notes", "Notes.read", "Notes.parse"])
      assert.deepStrictEqual(called(users(at.Note).gives), ["Notes", "Notes.read", "Notes.parse"])
      assert.deepStrictEqual(called(users(at.Note).takes), ["Notes.follow", "Notes.words", "Notes.layerMemory"])
      assert.deepStrictEqual(called(users(at.Notes).gives), ["Notes.layer", "Notes.layerMemory"])
      assert.deepStrictEqual(called(users(at.Notes).needs), ["Notes.read", "Notes.follow", "Notes.whenFree"])
      assert.deepStrictEqual(called(users(at.FileSystem).needs), ["Notes.follow", "Notes.layer"])
    })
  )

  it.effect("knows a service with the layers that give it", () =>
    Effect.gen(function* () {
      const { known } = yield* Small
      const { from, provided, says } = Option.getOrThrow(known.known(at.Notes))
      assert.strictEqual(from, "effect-comfy")
      assert.strictEqual(textOf(says), "Reads and writes notes.")
      assert.deepStrictEqual(
        Array.map(provided ?? [], ({ name }) => name),
        ["Notes.layer", "Notes.layerMemory"]
      )
    })
  )

  it.effect("is a list in which every name is there once", () =>
    Effect.gen(function* () {
      const { entries, known } = yield* Small
      const tones = makeTones(() => false)
      const read = Array.map(entries, (entry) => ({ entry, relations: relationsOf(entry) }))
      const listing = listingOf({ read, known, tones })
      assert.deepStrictEqual(doubles(listing), [])
      const found = Array.findFirst(listing.exports, ({ name }) => name === "Notes.read")
      const { fails, gives, needs, type = [] } = Option.getOrThrow(found)
      assert.strictEqual(textOf(type), "(name: string) => Effect<Note, NoteNotFound | NoteLocked, Notes>")
      assert.deepStrictEqual(
        [gives, Array.sort(fails, Order.String), needs],
        [[at.Note], [at.NoteLocked, at.NoteNotFound], [at.Notes]]
      )
      // Another that is called the same would be a second answer for one name.
      assert.lengthOf(doubles({ ...listing, names: { ...listing.names, "/reference/pool/Notes#Notes": "Notes" } }), 1)
    })
  )

  it.effect("has code to answer an error, and to answer all of an effect's", () =>
    Effect.gen(function* () {
      const { entries, entry } = yield* Small
      const handling = makeHandling(entries)
      assert.strictEqual(
        makeCatching(entries)(entry("NoteError.NoteLocked")).source,
        `Effect.catchTag("NoteLocked", ({ title, by }) => \u{2026})`
      )
      const { source } = Option.getOrThrow(handling(channelsOf(entry("Notes.follow"))))
      assert.strictEqual(source, "Stream.catchTags({\n  NoteLocked: ({ title, by }) => \u{2026}\n})")
      // There is no function that does this for a layer.
      assert.isTrue(Option.isNone(handling(channelsOf(entry("Notes.layer")))))
    })
  )
})

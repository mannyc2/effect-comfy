import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, String } from "effect"
import { Component } from "effect/ui"
import { Story } from "effect/ui/testing"
import {
  AskSlow,
  Forget,
  KeepTry,
  LayAgain,
  Message,
  OpenFile,
  PointAt,
  SaveEach,
  SaveFile,
  ShowVersion
} from "../../src/page/commands.ts"
import { Going, left, Retouch } from "../../src/page/Retouch.ts"
import { type Facts, Progress } from "../../src/page/Runner.ts"

const props = { pixels: 1024 * 1024, pretend: false, samples: [] }

const part = {
  box: { x: 100, y: 80, width: 200, height: 120 },
  around: false,
  share: 0.05,
  outline: [],
  region: { x: 0, y: 0, width: 640, height: 480 },
  softer: 1,
  color: "rgb(20 20 24)"
}

const tap = { kind: "tap" as const, take: true, points: [[150, 120] as const], radius: 20 }

const spot = { x: 500, y: 300, width: 40, height: 30, pixels: 900, strength: 12 }

const facts = (elsewhere: Facts["elsewhere"] = []): Facts => ({
  around: { pixels: 280_000, different: 0, most: 0, reach: 0 },
  elsewhere,
  same: 1,
  moved: [],
  seam: null
})

const saved = { type: "image/png" as const, pixels: 280_000, own: 270_000, different: 0, most: 0 }

const ready = (id: string, elsewhere: Facts["elsewhere"] = []) =>
  Message.ProgressedTry({
    id,
    progress: Progress.Ready({ facts: facts(elsewhere), ms: 8000 })
  })

// A photo with a part marked in it, and `words` asked for.
const asked = Effect.fnUntraced(function* (words: string) {
  const story = yield* Story.make(Retouch, props)
  return story
    .send(Message.OpenedPhoto({ name: "shoes.jpg", width: 2400, height: 1600, sample: null, reduced: false }))
    .resolve(PointAt, Message.PointedAt({ part: null }))
    .send(Message.Marked({ mark: tap }))
    .resolve(PointAt, Message.PointedAt({ part }))
    .send(Message.UpdatedWords({ words }))
    .send(Message.Asked())
})

// The page asks after each finished try which of them were slow.
const nothingSlow = Message.ToldSlow({ slow: [] })

const running = (subscriptions: ReadonlyArray<string>) =>
  Array.filter(subscriptions, (key) => String.startsWith(key, "try"))
// What the page showed of the earlier tries is let go of.
const forgotten = Component.noop

const numbers = (tries: ReadonlyArray<{ readonly number: number }>) => Array.map(tries, ({ number }) => number)

describe("Retouch", () => {
  it.effect("runs four tries, each with a seed of its own", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream leather")
      assert.deepStrictEqual(
        Array.map(story.model.tries, ({ seed }) => seed),
        [1, 2, 3, 4]
      )
      assert.lengthOf(running(story.subscriptions), 4)
      // Asked again, more of them stand beside the first ones.
      story.send(Message.Asked())
      assert.deepStrictEqual(numbers(left(story.model)), [1, 2, 3, 4, 5, 6, 7, 8])
      story.send(Message.UpdatedWords({ words: "Make the laces navy" })).send(Message.Asked())
      assert.deepStrictEqual(
        Array.map(story.model.tries.slice(7), ({ number, words }) => [number, words] as const),
        [
          [8, "Make the laces cream leather"],
          [9, "Make the laces navy"],
          [10, "Make the laces navy"],
          [11, "Make the laces navy"],
          [12, "Make the laces navy"]
        ]
      )
    })
  )

  it.effect("keeps the tries while the photo is looked at, until another part is asked for", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream leather")
      story
        .send(Message.ClickedBack())
        .send(Message.Marked({ mark: { kind: "tap", take: true, points: [[900, 700]], radius: 20 } }))
        .resolve(PointAt, Message.PointedAt({ part: { ...part, share: 0.2 } }))
      assert.lengthOf(running(story.subscriptions), 4)
      // Back at the tries, the marks are theirs again.
      story
        .send(Message.ClickedTries())
        .expectExact(PointAt.make({ marks: [tap], pixels: props.pixels, around: false }))
      story.resolve(PointAt, Message.PointedAt({ part }))
      story
        .send(Message.ClickedBack())
        .send(Message.Marked({ mark: { kind: "tap", take: true, points: [[900, 700]], radius: 20 } }))
        .resolve(PointAt, Message.PointedAt({ part: { ...part, share: 0.2 } }))
        .send(Message.Asked())
        .resolve(Forget, forgotten)
      assert.deepStrictEqual(numbers(story.model.tries), [1, 2, 3, 4])
      assert.strictEqual(story.model.tried?.part.share, 0.2)
      assert.lengthOf(running(story.subscriptions), 4)
    })
  )

  it.effect("stops a try that is thrown out, and runs it again when it is brought back", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream leather")
      story.send(Message.ThrewOut({ id: "try-2" }))
      assert.deepStrictEqual(numbers(left(story.model)), [1, 3, 4])
      assert.lengthOf(running(story.subscriptions), 3)
      story.send(Message.TookBack())
      assert.lengthOf(running(story.subscriptions), 4)
    })
  )

  it.effect("goes on to the next try when the one that is looked at is thrown out", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream leather")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(ready("try-4"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.OpenedTry({ id: "try-4" }))
        .send(Message.ThrewOut({ id: "try-4" }))
      assert.strictEqual(story.model.open, "try-1")
    })
  )

  it.effect("lays what was drawn in again, without a new run, when only its colour is wanted", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream leather")
      assert.strictEqual(story.model.way, "new")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ChoseWay({ way: "color" }))
        .expectExact(LayAgain.make({ id: "try-1", surface: "photo", letIn: [] }))
      story.resolve(LayAgain, Message.RelaidTry({ id: "try-1", facts: facts() }))
      // One that was still being drawn comes in the way it was asked for, and is laid in again too.
      story.send(ready("try-2")).resolve(AskSlow, nothingSlow).expectExact(LayAgain)
      story.resolve(LayAgain, Message.RelaidTry({ id: "try-2", facts: facts() }))
      assert.lengthOf(running(story.subscriptions), 2)
    })
  )

  it.effect("lets in what else a try changed, and leaves it out again", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make it a blue bottle with a cork")
      story
        .send(ready("try-1", [spot]))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ToggledLetIn({ id: "try-1" }))
        .expectExact(LayAgain.make({ id: "try-1", surface: "try", letIn: [{ x: 500, y: 300, width: 40, height: 30 }] }))
      story
        .resolve(LayAgain, Message.RelaidTry({ id: "try-1", facts: facts() }))
        .send(Message.ToggledLetIn({ id: "try-1" }))
        .expectExact(LayAgain.make({ id: "try-1", surface: "try", letIn: [] }))
      story.resolve(LayAgain, Message.RelaidTry({ id: "try-1", facts: facts([spot]) }))
    })
  )

  it.effect("turns to what is around the part when the words ask for another place, and marks it anew", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make it")
      // Next to its tries the sentence stays about the part.
      story.send(Message.UpdatedWords({ words: "Put it on white marble" }))
      assert.strictEqual(story.model.way, "new")
      story
        .send(Message.ClickedBack())
        .send(Message.UpdatedWords({ words: "Put it on white marble" }))
        .expectExact(PointAt.make({ marks: [tap], pixels: props.pixels, around: true }))
      story
        .resolve(PointAt, Message.PointedAt({ part: { ...part, around: true } }))
        .send(Message.Asked())
        .resolve(Forget, forgotten)
      assert.lengthOf(running(story.subscriptions), 4)
    })
  )

  it.effect("tries each colour of a list once, from one number, and saves a file for each", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream, navy and red")
      assert.deepStrictEqual(
        Array.map(story.model.tries, ({ label, seed, words }) => [label, seed, words] as const),
        [
          ["cream", 1, "Make the laces cream"],
          ["navy", 1, "Make the laces navy"],
          ["red", 1, "Make the laces red"]
        ]
      )
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(ready("try-3"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ClickedSaveEach())
        .expectExact(
          SaveEach.make({
            name: "shoes.jpg",
            tries: [
              { id: "try-1", label: "cream" },
              { id: "try-3", label: "red" }
            ],
            version: 0
          })
        )
      story.resolve(SaveEach, Message.SavedFile({ files: 2, ...saved, version: 0 }))
    })
  )

  it.effect("makes the try that is kept the photo, and is ready for the next part", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream")
      // Nothing is kept before it is drawn.
      story.send(Message.ClickedKeep({ id: "try-1" }))
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ClickedKeep({ id: "try-1" }))
        .expectExact(KeepTry)
      story
        .resolve(KeepTry, Message.KeptTry({ version: 1, words: "Make the laces cream" }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, Message.PointedAt({ part: null }))
      assert.deepStrictEqual(
        Array.map(story.model.versions, ({ number, words }) => [number, words] as const),
        [[1, "Make the laces cream"]]
      )
      assert.lengthOf(story.model.tries, 0)
      assert.lengthOf(running(story.subscriptions), 0)
    })
  )

  it.effect("keeps a try once, though Keep is pressed twice", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ClickedKeep({ id: "try-1" }))
        .keepPending(KeepTry)
        .send(Message.ClickedKeep({ id: "try-1" }))
        .expectExact(KeepTry)
      // Nothing says it is in the photo before it is.
      assert.lengthOf(story.model.versions, 0)
      story
        .resolve(KeepTry, Message.KeptTry({ version: 1, words: "Make the laces cream" }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, Message.PointedAt({ part: null }))
      assert.lengthOf(story.model.versions, 1)
    })
  )

  it.effect("remembers that tries were asked for while it looks for the part's edge", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Retouch, props)
      story
        .send(Message.OpenedPhoto({ name: "shoes.jpg", width: 2400, height: 1600, sample: null, reduced: false }))
        .resolve(PointAt, Message.PointedAt({ part: null }))
        .send(Message.Marked({ mark: tap }))
        .send(Message.UpdatedWords({ words: "Make the laces cream" }))
        .send(Message.Asked())
      assert.lengthOf(story.model.tries, 0)
      story.resolve(PointAt, Message.PointedAt({ part }))
      assert.lengthOf(running(story.subscriptions), 4)
      assert.strictEqual(story.model.tried?.part.share, part.share)
    })
  )

  it.effect("asks before another photo takes the place of work that no file has", () =>
    Effect.gen(function* () {
      const other = new File([], "other.jpg")
      const story = yield* asked("Make the laces cream")
      assert.notInclude(story.subscriptions, "unsaved")
      story.send(ready("try-1")).resolve(AskSlow, nothingSlow)
      assert.isTrue(story.model.unsaved)
      story.send(Message.ChoseFile({ file: other })).expectExact()
      assert.deepStrictEqual(story.model.going, Going.File({ file: other }))
      story.send(Message.ClickedStay())
      assert.isNull(story.model.going)
      assert.lengthOf(story.model.tries, 4)
      // Once it is saved there is nothing to ask.
      story
        .send(Message.ClickedKeep({ id: "try-1" }))
        .resolve(KeepTry, Message.KeptTry({ version: 1, words: "Make the laces cream" }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, Message.PointedAt({ part: null }))
        .send(Message.ClickedSave({ type: "image/png" }))
        .resolve(SaveFile, Message.SavedFile({ files: 1, ...saved, version: 1 }))
        .send(Message.ChoseFile({ file: other }))
        .expectExact(OpenFile)
      story
        .resolve(
          OpenFile,
          Message.OpenedPhoto({ name: "other.jpg", width: 800, height: 600, sample: null, reduced: false })
        )
        .resolve(PointAt, Message.PointedAt({ part: null }))
      assert.lengthOf(story.model.versions, 0)
    })
  )

  it.effect("names a file after the changes in it, and still asks about those that were left out", () =>
    Effect.gen(function* () {
      const nothing = Message.PointedAt({ part: null })
      const story = yield* asked("Make the laces cream")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ClickedKeep({ id: "try-1" }))
        .resolve(KeepTry, Message.KeptTry({ version: 1, words: "Make the laces cream" }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, nothing)
        .send(Message.KeptTry({ version: 2, words: "Make the sole white" }))
        .resolve(PointAt, nothing)
        .send(Message.ShowedVersion({ version: 1 }))
        .resolve(PointAt, nothing)
        .send(Message.KeptTry({ version: 3, words: "Make the heel black" }))
        .resolve(PointAt, nothing)
        .send(Message.ShowedVersion({ version: 0 }))
        .resolve(PointAt, nothing)
        .send(Message.ClickedSave({ type: "image/png" }))
        .resolve(SaveFile, Message.SavedFile({ files: 1, ...saved, version: 0 }))
      assert.isTrue(story.model.unsaved)
      story
        .send(Message.ShowedVersion({ version: 3 }))
        .resolve(PointAt, nothing)
        .send(Message.ClickedSave({ type: "image/png" }))
        .expectExact(
          SaveFile.make({ name: "shoes.jpg", label: "laces cream heel black", type: "image/png", version: 3 })
        )
      story.resolve(SaveFile, Message.SavedFile({ files: 1, ...saved, version: 3 }))
      assert.isFalse(story.model.unsaved)
    })
  )

  it.effect("keeps the tries when the version they are for is clicked, and asks before another one is shown", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.ClickedKeep({ id: "try-1" }))
        .resolve(KeepTry, Message.KeptTry({ version: 1, words: "Make the laces cream" }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, Message.PointedAt({ part: null }))
        .send(Message.Marked({ mark: tap }))
        .resolve(PointAt, Message.PointedAt({ part }))
        .send(Message.UpdatedWords({ words: "Make the sole white" }))
        .send(Message.Asked())
        .send(Message.ChoseVersion({ version: 1 }))
      assert.lengthOf(running(story.subscriptions), 4)
      story.send(Message.ChoseVersion({ version: 0 }))
      assert.lengthOf(running(story.subscriptions), 4)
      story
        .send(Message.ClickedLeave())
        .resolve(ShowVersion, Message.ShowedVersion({ version: 0 }))
        .resolve(Forget, forgotten)
        .resolve(PointAt, Message.PointedAt({ part: null }))
      assert.lengthOf(story.model.tries, 0)
      assert.strictEqual(story.model.version, 0)
    })
  )

  it.effect("takes no speck for the part when someone taps, and a line instead of the tap", () =>
    Effect.gen(function* () {
      const speck = Message.PointedAt({ part: { ...part, share: 0.0002 } })
      const story = yield* Story.make(Retouch, props)
      story
        .send(Message.OpenedPhoto({ name: "shoes.jpg", width: 2400, height: 1600, sample: null, reduced: false }))
        .resolve(PointAt, Message.PointedAt({ part: null }))
        .send(Message.Marked({ mark: tap }))
        .resolve(PointAt, speck)
      assert.strictEqual(story.model.part, null)
      // Who rubs over something that small means it.
      story.send(Message.Marked({ mark: { ...tap, kind: "rub" } })).resolve(PointAt, speck)
      assert.strictEqual(story.model.part?.share, 0.0002)
      // A line is drawn instead of the taps before it, and in addition to anything else.
      const line = { ...tap, kind: "loop" as const }
      story.send(Message.Marked({ mark: line })).resolve(PointAt, speck)
      assert.lengthOf(story.model.marks, 3)
      story
        .send(Message.ClickedClearMarks())
        .resolve(PointAt, Message.PointedAt({ part: null }))
        .send(Message.Marked({ mark: tap }))
        .resolve(PointAt, speck)
        .send(Message.Marked({ mark: line }))
        .resolve(PointAt, Message.PointedAt({ part }))
      assert.deepStrictEqual(story.model.marks, [line])
    })
  )

  it.effect("goes one step back at a time with the browser's Back, and asks before the photo is left", () =>
    Effect.gen(function* () {
      const story = yield* asked("Make the laces cream")
      story
        .send(ready("try-1"))
        .resolve(AskSlow, nothingSlow)
        .send(Message.OpenedTry({ id: "try-1" }))
        .send(Message.PressedBack())
      assert.isNull(story.model.open)
      story.send(Message.PressedBack())
      assert.isTrue(story.model.saying)
      assert.lengthOf(story.model.tries, 4)
      story.send(Message.PressedBack())
      assert.deepStrictEqual(story.model.going, Going.Start())
      story.send(Message.PressedBack())
      assert.isNull(story.model.going)
      assert.isNotNull(story.model.photo)
    })
  )

  it.effect("opens a sample with its part marked and its words said", () =>
    Effect.gen(function* () {
      const line = { kind: "loop" as const, take: true, points: [[0.5, 0.25] as const], radius: 0.01 }
      const story = yield* Story.make(Retouch, {
        ...props,
        samples: [{ path: "/shoe", name: "shoe.jpg", says: "", shows: "", words: "Make the shoe green", marks: [line] }]
      })
      story
        .send(Message.OpenedPhoto({ name: "shoe.jpg", width: 2000, height: 1000, sample: "/shoe", reduced: false }))
        .expectExact(
          PointAt.make({
            marks: [{ ...line, points: [[1000, 250]], radius: 20 }],
            pixels: props.pixels,
            around: false
          })
        )
      story.resolve(PointAt, Message.PointedAt({ part })).send(Message.Asked())
      assert.deepStrictEqual(
        Array.map(story.model.tries, ({ laid, words }) => [laid, words] as const),
        Array.replicate(["photo", "Make the shoe green"] as const, 4)
      )
    })
  )
})

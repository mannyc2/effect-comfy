/** A run over the cable, told: where both sides are now, and the record of what went between them. */
import { Array, Data, Match, Option, Schema, Predicate, String } from "effect"
import { type Place, type Question, Seen } from "./Seen.ts"

/** One line of the record. What goes from one side to the other can get lost on the way. The cable goes `out` and `in`. */
export const Row = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["ask", "tell", "out", "in"]),
  text: Schema.String,
  isLost: Schema.Boolean
})
export type Row = typeof Row.Type

export interface Story {
  readonly rows: ReadonlyArray<Row>
  /** The step that the program knows of. */
  readonly heard: number
  /** The step that ComfyUI is at. */
  readonly reached: number
  readonly of: number
  readonly isDone: boolean
  /** Whether the program heard from ComfyUI since the cable was last pulled. */
  readonly isBack: boolean
  /** How often the cable was out. */
  readonly pulls: number
  /** How often ComfyUI took the prompt. */
  readonly taken: number
  /** How many messages went each way, and how many got lost. */
  readonly traffic: {
    readonly asked: number
    readonly told: number
    readonly lost: number
    readonly knocked: number
  }
  readonly picture: Option.Option<string>
}

type Entry = Data.TaggedEnum<{
  Asks: { readonly question: Question; readonly isLost: boolean }
  Answers: { readonly question: Question; readonly place: Place | undefined }
  Steps: { readonly from: number; readonly to: number; readonly isHeard: boolean; readonly isDone: boolean }
  Knocks: { readonly times: number }
  Out: { readonly at: number }
  In: { readonly after: number }
}>
const Entry = Data.taggedEnum<Entry>()

type Entries = ReadonlyArray<Entry>
const noEntries: Entries = []

const isOut = Entry.$is("Out")
const isCut = (entry: Entry): boolean => isOut(entry) || Predicate.isTagged(entry, "In")

/** Changes the last entry that is one of these, or adds one: a new one after `cut`. */
const changeOrAdd = <E extends Entry>(
  entries: Entries,
  isIt: (entry: Entry) => entry is E,
  change: (entry: E) => Entry,
  added: Entry,
  cut: (entry: Entry) => boolean = isCut
): Entries => {
  const since = Option.getOrElse(
    Array.findLastIndex(entries, (entry) => cut(entry)),
    () => -1
  )
  const index = Option.filter(
    Array.findLastIndex(entries, (entry) => isIt(entry)),
    (found) => found > since
  )
  return Option.match(index, {
    onNone: () => Array.append(entries, added),
    onSome: (found) => Array.map(entries, (entry, i) => (i === found && isIt(entry) ? change(entry) : entry))
  })
}

const isKnocks = Entry.$is("Knocks")
const isSteps = Entry.$is("Steps")
const asks = (entry: Entry, question: Question): entry is Data.TaggedEnum.Value<Entry, "Asks"> =>
  Predicate.isTagged(entry, "Asks") && entry.question === question
const answers = (entry: Entry, question: Question): entry is Data.TaggedEnum.Value<Entry, "Answers"> =>
  Predicate.isTagged(entry, "Answers") && entry.question === question
const stepped = (entry: Entry, isHeard: boolean): entry is Data.TaggedEnum.Value<Entry, "Steps"> =>
  isSteps(entry) && entry.isHeard === isHeard

/** Whether the program knows that the picture is there. What it still asks is where. */
const knows = (entries: Entries): boolean =>
  Array.some(
    entries,
    (entry) => (stepped(entry, true) && entry.isDone) || (answers(entry, "find") && entry.place === "done")
  )

const enter = (entries: Entries, seen: Seen): Entries =>
  Seen.match(seen, {
    Began: () => entries,
    Asked: ({ question }) => {
      const last = Array.last(entries)
      // It looks in the queue and then in the history, which is one question to someone who reads this.
      const isSame = Option.exists(last, (entry) => asks(entry, question) || answers(entry, question))
      return question === "fetch" || isSame || knows(entries)
        ? entries
        : Array.append(entries, Entry.Asks({ question, isLost: false }))
    },
    Answered: ({ place, question }) =>
      question === "find" && knows(entries)
        ? entries
        : changeOrAdd(
            entries,
            (entry) => answers(entry, question),
            (entry) => ({ ...entry, place: place ?? entry.place }),
            Entry.Answers({ question, place })
          ),
    Unanswered: ({ question }) =>
      changeOrAdd(
        entries,
        (entry) => asks(entry, question),
        (entry) => ({ ...entry, isLost: true }),
        Entry.Asks({ question, isLost: true }),
        // It can have been on its way when the cable was pulled.
        (entry) => answers(entry, question)
      ),
    Knocked: () =>
      changeOrAdd(
        entries,
        (each) => isKnocks(each),
        ({ times }) => Entry.Knocks({ times: times + 1 }),
        Entry.Knocks({ times: 1 }),
        (each) => isOut(each)
      ),
    Took: () => entries,
    Stepped: ({ isHeard, step }) =>
      changeOrAdd(
        entries,
        (entry) => stepped(entry, isHeard),
        (entry) => ({ ...entry, to: step }),
        Entry.Steps({ from: step, to: step, isHeard, isDone: false }),
        // What it says before the program is back is lost like the rest.
        isHeard ? isCut : isOut
      ),
    Finished: ({ isHeard }) =>
      changeOrAdd(
        entries,
        (entry) => stepped(entry, isHeard),
        (entry) => ({ ...entry, isDone: true }),
        Entry.Steps({ from: 0, to: 0, isHeard, isDone: true }),
        isHeard ? isCut : isOut
      ),
    Pulled: ({ at }) => Array.append(entries, Entry.Out({ at })),
    Plugged: ({ at }) =>
      Array.append(
        entries,
        Entry.In({
          after: Option.match(
            Array.findLast(entries, (each) => isOut(each)),
            { onNone: () => 0, onSome: (out) => at - out.at }
          )
        })
      ),
    Got: () => entries
  })

const steps = ({ from, isDone, to }: Data.TaggedEnum.Value<Entry, "Steps">): string => {
  const which = from === to ? `Step ${to}` : `Steps ${from} to ${to}`
  return to === 0 ? "Done" : isDone ? `${which}, done` : which
}

const places: Record<Place, string> = { waits: "It waits", runs: "It runs", done: "It’s done" }

/** A prompt's id, as short as people write one. */
export const shortId = (promptId: string): string => String.slice(promptId, 0, 4)

const wordsOf = (id: string) =>
  Match.type<Entry>().pipe(
    Match.withReturnType<Omit<Row, "id">>(),
    Match.tagsExhaustive({
      Asks: ({ isLost, question }) => ({
        kind: "ask",
        text:
          question === "find"
            ? `Do you have prompt ${id}?`
            : question === "run"
              ? `Run this as prompt ${id}`
              : "The picture, please",
        isLost
      }),
      Answers: ({ place, question }) => ({
        kind: "tell",
        text:
          question === "find"
            ? place === undefined
              ? "No"
              : places[place]
            : question === "run"
              ? "Queued"
              : "Here is the picture",
        isLost: false
      }),
      Steps: (entry) => ({ kind: "tell", text: steps(entry), isLost: !entry.isHeard }),
      Knocks: ({ times }) => ({
        kind: "ask",
        text: times === 1 ? "Are you there?" : `Are you there? ${times} times`,
        isLost: true
      }),
      Out: () => ({ kind: "out", text: "The cable is out", isLost: false }),
      In: ({ after }) => ({ kind: "in", text: `Back in after ${(after / 1000).toFixed(1)} s`, isLost: false })
    })
  )

const isTold = (each: Seen, heard: boolean): boolean =>
  (Seen.guards.Stepped(each) || Seen.guards.Finished(each)) && each.isHeard === heard

/** Tells what was seen since the program first asked for the picture. */
export const storyOf = (seen: ReadonlyArray<Seen>): Story => {
  const id = Option.match(
    Array.findFirst(seen, (each) => Seen.guards.Began(each)),
    {
      onNone: () => "",
      onSome: ({ promptId }) => shortId(promptId)
    }
  )
  const words = wordsOf(id)
  const told = Array.filter(seen, (one) => Seen.guards.Stepped(one))
  const last = Array.last(told)
  const isDone = Array.some(seen, (one) => Seen.guards.Finished(one))
  const got = Array.findLast(seen, (one) => Seen.guards.Got(one))
  const isOf = (is: (each: Seen) => boolean) => Array.countBy(seen, (each) => is(each))

  const lastPull = Option.getOrElse(
    Array.findLastIndex(seen, (one) => Seen.guards.Pulled(one)),
    () => -1
  )
  return {
    rows: Array.map(
      Array.reduce(seen, noEntries, (entries, one) => enter(entries, one)),
      (entry, index) => ({
        id: `r${index}`,
        ...words(entry)
      })
    ),
    heard: Option.match(
      Array.findLast(told, ({ isHeard }) => isHeard),
      { onNone: () => 0, onSome: ({ step }) => step }
    ),
    reached: Option.match(last, { onNone: () => 0, onSome: ({ step }) => step }),
    of: Option.match(last, { onNone: () => 0, onSome: ({ of }) => of }),
    isDone,
    isBack:
      lastPull === -1 ||
      Array.some(Array.drop(seen, lastPull), (each) => isTold(each, true) || Seen.guards.Answered(each)),
    pulls: isOf((one) => Seen.guards.Pulled(one)),
    taken: isOf((one) => Seen.guards.Took(one)),
    traffic: {
      asked: isOf((one) => Seen.guards.Asked(one)),
      told: isOf((each) => Seen.guards.Answered(each) || isTold(each, true)),
      lost: isOf((each) => isTold(each, false)),
      knocked: isOf((one) => Seen.guards.Knocked(one))
    },
    picture: Option.map(got, ({ href }) => href)
  }
}

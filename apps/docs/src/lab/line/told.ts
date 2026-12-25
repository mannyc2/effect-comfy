/** A run over the cable as it is seen, with its record drawn along. */
import { Effect, Option, Stream, Array } from "effect"
import { drawRecord } from "./draw.ts"
import type { Seen } from "./Seen.ts"
import { type Row, storyOf } from "./story.ts"

const isSame = (one: ReadonlyArray<Row>, other: ReadonlyArray<Row>): boolean =>
  one.length === other.length &&
  Array.every(
    one,
    ({ isLost, text }, index) =>
      text === Option.getOrUndefined(Array.get(other, index))?.text &&
      isLost === Option.getOrUndefined(Array.get(other, index))?.isLost
  )

export const drawBoth = (rows: ReadonlyArray<Row>) =>
  Effect.all({ wide: drawRecord(rows, "wide"), narrow: drawRecord(rows, "narrow") })

export const told = <E, R>(run: Stream.Stream<Seen, E, R>) =>
  run.pipe(
    Stream.mapAccum(
      (): { readonly seen: ReadonlyArray<Seen>; readonly rows: ReadonlyArray<Row> | undefined } => ({
        seen: [],
        rows: undefined
      }),
      ({ rows, seen }, each) => {
        const all = [...seen, each]
        const next = storyOf(all).rows
        const isNew = rows === undefined || !isSame(rows, next)
        return [
          { seen: all, rows: isNew ? next : rows },
          [{ seen: each, rows: isNew ? Option.some(next) : Option.none() }]
        ]
      }
    ),
    Stream.mapEffect(({ rows, seen }) =>
      Option.match(rows, {
        onNone: () => Effect.succeed({ seen }),
        onSome: (each) => Effect.map(Effect.orDie(drawBoth(each)), (drawings) => ({ seen, drawings }))
      })
    )
  )

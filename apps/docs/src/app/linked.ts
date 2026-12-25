/** The parts of a page that someone goes to by a link, one after the other. */
import { Effect, Option, Stream, String } from "effect"
import { Router } from "effect/ui"

export const idOf = (hash: string): Option.Option<string> =>
  hash.length > 1 ? Option.liftThrowable(() => decodeURIComponent(String.slice(hash, 1)))() : Option.none()

type Place = Pick<Router.Location, "action" | "index" | "seq">

/**
 * Going back leads to where the reader was, not to a part. The router keeps
 * its `pop` for the links within the page that someone follows after that, so
 * only another page, or an earlier entry of this one, is really a way back.
 */
const wentBack = (last: Option.Option<Place>, { action, index, seq }: Place): boolean =>
  action === "pop" && Option.match(last, { onNone: () => true, onSome: (at) => seq !== at.seq || index < at.index })

/** Another page has another `seq`, and an earlier entry of this one a lower index. */
const staysHere = (last: Option.Option<Place>, { index, seq }: Place): boolean =>
  Option.exists(last, (at) => seq === at.seq && index >= at.index)

const partsOf = (
  isLed: (last: Option.Option<Place>, place: Place) => boolean
): Stream.Stream<string, never, Router.Router> =>
  Stream.unwrap(
    Effect.map(Router.Router, ({ changes }) =>
      Stream.mapAccum(
        changes,
        () => Option.none<Place>(),
        (last, place) => [Option.some(place), isLed(last, place) ? Option.toArray(idOf(place.hash)) : []]
      )
    )
  )

export const linkedParts = partsOf((last, place) => !wentBack(last, place))

/** Only those that a link on the same page led to. */
export const linkedPartsHere = partsOf((last, place) => staysHere(last, place))

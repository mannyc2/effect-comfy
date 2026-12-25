/** Tells which of so many rows of an element the pointer is over. */
import { Effect, Queue, Schema, Stream } from "effect"
import { Mount } from "effect/ui"

/** A row from 0, or none when the pointer has left. */
export const Under = Schema.Struct({ row: Schema.NullOr(Schema.Int) })
export type Under = typeof Under.Type

export const RowUnder = Mount.makeStream("RowUnder", { args: { rows: Schema.Int } }, (element: HTMLElement, { rows }) =>
  Stream.callback<Under>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const quiet = new AbortController()
        const { signal } = quiet
        let last: number | null = null
        const tell = (row: number | null) => {
          if (row !== last) {
            last = row
            Queue.offerUnsafe(queue, { row })
          }
        }
        element.addEventListener(
          "pointermove",
          ({ clientY }) => {
            const { height, top } = element.getBoundingClientRect()
            const row = Math.floor(((clientY - top) / height) * rows)
            tell(Math.min(rows - 1, Math.max(0, row)))
          },
          { signal }
        )
        element.addEventListener("pointerleave", () => tell(null), { signal })
        return quiet
      }),
      (quiet) => Effect.sync(() => quiet.abort())
    )
  )
)

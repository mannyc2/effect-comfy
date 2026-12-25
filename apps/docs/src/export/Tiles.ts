/** One of a few, each with a small picture of what it gives: with its name below, or as a row of swatches. */
import { Array, Option } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { RadioGroup } from "effect/ui/kit"

export interface Tile<V extends string> {
  readonly value: V
  readonly label: string
}

export const Tiles = <M, V extends string>(
  h: Html.H<M>,
  options: {
    /** What is chosen, as its heading. */
    readonly name: string
    readonly value: V
    readonly tiles: ReadonlyArray<Tile<V>>
    /** The name of the chosen one alone, beside the heading. */
    readonly swatches?: boolean
    readonly art: (value: V) => View.Content<M>
    readonly onPick: (value: V) => M
  }
) => {
  const { art, name, onPick, swatches = false, tiles, value } = options
  const at = (picked: string) => Array.findFirst(tiles, (tile) => tile.value === picked)
  return RadioGroup(h, {
    key: name,
    props: { value, items: Array.map(tiles, (tile) => ({ value: tile.value })) },
    onEmit: {
      Picked: ({ value: picked }) => Option.getOrUndefined(Option.map(at(picked), (tile) => onPick(tile.value)))
    },
    view: (group) =>
      h.div.class("tiles").children(
        h.h3.class("export-name").children(
          name,
          swatches &&
            h.span.class("export-chosen").children(
              Option.getOrElse(
                Option.map(at(value), ({ label }) => label),
                () => ""
              )
            )
        ),
        group.root(h.div.class("tiles-row", swatches && "is-swatches").attr("aria-label", name)).children(
          Array.map(tiles, (tile) =>
            group
              .radio({ element: h.button.class("tile"), value: tile.value })
              .attrs(swatches ? { "aria-label": tile.label, title: tile.label } : {})
              .children(
                h.span.class("tile-art").attr("aria-hidden", "true").children(art(tile.value)),
                !swatches && tile.label
              )
          )
        )
      )
  })
}

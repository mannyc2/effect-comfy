/** A few files of code in one place, each behind its name. */
import { Array } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Tabs } from "./Tabs.ts"

export const Files = <M, R>(
  h: Html.H<M>,
  options: {
    /** Tells it from others in the same view. */
    readonly key: string
    readonly open: string
    readonly files: ReadonlyArray<{ readonly name: string; readonly body: View.Content<M, R> }>
    readonly onOpen: (name: string) => M
    /** What goes at the end of the names, such as a button that copies the file. */
    readonly extra?: View.Content<M, R>
  }
) =>
  Tabs(h, {
    key: options.key,
    name: "Files",
    look: "box",
    value: options.open,
    tabs: Array.map(options.files, ({ body, name }) => ({ value: name, name, body })),
    end: options.extra,
    onPick: options.onOpen
  })

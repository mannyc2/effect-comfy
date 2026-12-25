/** Keys to press, each in a cap: together, or one after another. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"

export const Keys = <M>(h: Html.H<M>, keys: ReadonlyArray<string>) =>
  h.span.class("keys").children(Array.map(keys, (each) => h.kbd.key(each).children(each)))

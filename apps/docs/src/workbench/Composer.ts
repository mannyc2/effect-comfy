/** What the workflow is to paint, in a box with the button that runs it. The code and the graph have it as you type. */
import { Array, Option } from "effect"
import type { Html } from "effect/ui/html"
import { subjectOf } from "../estimate/settings.ts"
import { setupOf } from "../recipe/Setup.ts"
import { Button } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { TextBox } from "../ui/TextBox.ts"
import { ask, type Asked, type Bench } from "./Workbench.ts"

export const Composer = (h: Html.H<Asked>, { changes, mode, page }: Bench) =>
  h.div.class("composer").children(
    ...Option.match(subjectOf(setupOf(page, changes).workflow).prompt, {
      onNone: () => Array.empty(),
      onSome: ({ key, node, text }) => [
        TextBox(h, {
          name: "What to paint",
          value: text,
          onSet: (value) => ask.set({ node, key }, value),
          onEnter: ask.run("still")
        })
      ]
    }),
    Button(h, { onPress: ask.run(mode) }).children(
      Icon(h, mode === "live" ? "stop" : "play"),
      mode === "live" ? "Stop" : "Run"
    )
  )

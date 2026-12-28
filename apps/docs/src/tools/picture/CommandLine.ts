/** The picture as a command, under the panel that sets it. An option that someone just set stands out for a moment. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { quoted } from "../../engine/shell.ts"
import { CopyButton } from "../../ui/CopyButton.ts"
import { commandOf, flagsOf, program } from "./flags.ts"
import { lacksResult, type Shot } from "./shot.ts"

export const CommandLine = <M>(
  h: Html.H<M>,
  options: {
    readonly shot: Shot
    /** The picture that was there before anyone set anything. */
    readonly first: Shot
  }
) => {
  const { first, shot } = options
  const before = flagsOf(first)
  return h.div.class("picture-command").children(
    h.div.children(
      h.code.attr("aria-label", "The command that draws this picture").children(
        program,
        " ",
        quoted(shot.file),
        Array.flatMap(flagsOf(shot), (written) => [
          " ",
          h.span
            .key(written)
            .class("picture-flag", !Array.contains(before, written) && "is-new")
            .children(written)
        ])
      ),
      lacksResult(shot) &&
        h.p
          .key("lacks")
          .class("picture-lacks")
          .children("This part doesn’t show the result, so the command puts a gradient behind it.")
    ),
    CopyButton(h, { key: "copy", props: { text: commandOf(shot), name: "Copy the command", look: "icon" } })
  )
}

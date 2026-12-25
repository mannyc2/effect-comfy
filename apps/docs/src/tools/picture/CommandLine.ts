/** The picture as a command, under the panel that sets it. An option that someone just set stands out for a moment. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { quoted } from "../../engine/shell.ts"
import { CopyButton } from "../../ui/CopyButton.ts"
import { commandOf, flagsOf, program } from "./flags.ts"
import type { Shot } from "./shot.ts"

export const CommandLine = <M>(
  h: Html.H<M>,
  { first, shot }: { readonly shot: Shot; /** The picture that was there before anyone set anything. */ readonly first: Shot }
) => {
  const before = Array.map(flagsOf(first), ([, written]) => written)
  return h.div
    .class("picture-command")
    .children(
      h.code
        .attr("aria-label", "The command that draws this picture")
        .children(
          program,
          " ",
          h.span.key(`file ${shot.file}`).class("picture-file").children(quoted(shot.file)),
          Array.flatMap(flagsOf(shot), ([name, written]) => [
            " ",
            h.span
              .key(`${name} ${written}`)
              .class("picture-flag", !Array.contains(before, written) && "is-new")
              .children(written)
          ])
        ),
      CopyButton(h, { key: "copy", props: { text: commandOf(shot), name: "Copy the command", look: "icon" } })
    )
}

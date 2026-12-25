/** The two that are compared, as a sentence that can be changed, and the answer to it: what someone gets and gives up. */
import { Option } from "effect"
import type { Html } from "effect/ui/html"
import { MachineChoice } from "../../app/MachineChoice.ts"
import type { Gpu } from "../../data/Gpus.ts"
import { Files } from "../../recipe/Files.ts"
import { IconButton } from "../../ui/IconButton.ts"
import { Peek } from "../../ui/Peek.ts"
import { Pick, type PickOption } from "../../ui/Pick.ts"
import type { Comparison } from "./Comparison.ts"
import { areStrangers, filesOf, lackedOf, memoryOf, reasonOf, speedOf, strangeOf, type Two, votesOf } from "./words.ts"

export const Sentence = <M>(
  h: Html.H<M>,
  options: {
    readonly a: string
    readonly b: string
    readonly from: ReadonlyArray<PickOption>
    readonly to: ReadonlyArray<PickOption>
    readonly onPick: (side: "a" | "b", id: string) => M
    readonly onSwap: M
  }
) => {
  const { a, b, from, onPick, onSwap, to } = options
  return h.h1.class("sentence").children(
    "From ",
    Pick(h, {
      key: "a",
      props: { name: "The first workflow", value: a, options: from },
      onEmit: { Picked: ({ value }) => onPick("a", value) }
    }),
    " to ",
    Pick(h, {
      key: "b",
      props: { name: "The second workflow", value: b, options: to },
      onEmit: { Picked: ({ value }) => onPick("b", value) }
    }),
    " ",
    IconButton(h, { icon: "swap", name: "The other way round", onPress: onSwap })
  )
}

/** What the two cost and give. The files are known once the two are compared. */
export const Answer = <M>(
  h: Html.H<M>,
  options: { readonly two: Two; readonly comparison: Option.Option<Comparison>; readonly gpu: Gpu }
) => {
  const { comparison, gpu, two } = options
  const isStrange = Option.exists(comparison, (each) => areStrangers(each))
  const { after, before } = speedOf(two, gpu)
  const files = Option.map(comparison, (each) => ({ ...filesOf(each), lacked: lackedOf(each) }))
  const reason = isStrange ? Option.none() : reasonOf(two)
  return h.div.class("compare-answer").children(
    isStrange &&
      h.p.class("lead-summary").children(
        Option.getOrElse(
          Option.map(comparison, (each) => strangeOf(two, each)),
          () => ""
        )
      ),
    h.p
      .class(isStrange ? "lead-facts" : "lead-summary")
      .children(
        before,
        MachineChoice(h, { key: "machine", props: { look: "word" } }),
        after,
        Option.match(reason, { onNone: () => "", onSome: (words) => ` ${words}` })
      ),
    h.p.class("lead-facts").children(
      memoryOf(two),
      Option.getOrElse(
        Option.map(files, (each) => each.before),
        () => ""
      ),
      Option.getOrUndefined(
        Option.map(
          Option.filter(files, ({ words }) => words !== ""),
          ({ lacked, words }) =>
            Peek(h, {
              key: "files",
              props: { words, title: "Where the files go" },
              slots: { body: Files(h, lacked) }
            })
        )
      ),
      ". ",
      Option.getOrElse(votesOf(two), () => "")
    ),
    h.p.class("honest").children("Times, memory and votes are made up. Nobody has measured them yet.")
  )
}

/** What of a run is read aloud: that it goes on, and how it ended. Each line as it comes would be too much. */
import { Array, Option, String } from "effect"
import { spoken } from "../data/Time.ts"
import { Output } from "./Output.ts"
import { flat } from "./rows.ts"
import { wordsIn } from "./WebPage.ts"

const { Ended, Printed, Shown } = Output.guards

const counted = (lines: number): string =>
  lines === 0 ? "It printed nothing." : lines === 1 ? "It printed one line." : `It printed ${lines} lines.`

/** The last words on its web page, if it has one. */
const onPage = (outputs: ReadonlyArray<Output>): Option.Option<string> =>
  Option.map(
    Array.findLast(outputs, (each) => Shown(each)),
    ({ page }) => Array.join(wordsIn(page), " ")
  )

export const sayingOf = (outputs: ReadonlyArray<Output>): string => {
  const printed = Array.map(
    Array.filter(outputs, (each) => Printed(each)),
    ({ text }) => text
  )
  return Option.match(
    Array.findLast(outputs, (each) => Ended(each)),
    {
      onNone: () => "Running",
      onSome: ({ at, how }) =>
        how === "stopped"
          ? "Stopped"
          : how === "failed"
            ? // The last thing that a program prints is what it failed with.
              `Failed: ${Option.getOrElse(
                Option.map(Array.last(printed), (text) => flat(text)),
                () => "it did not say why"
              )}`
            : `Done in ${spoken(at / 1000)}. ${Option.getOrElse(onPage(outputs), () =>
                counted(Array.flatMap(printed, (text) => String.split(text, "\n")).length)
              )}`
    }
  )
}

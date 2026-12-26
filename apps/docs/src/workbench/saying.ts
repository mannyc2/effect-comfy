/** What of a run is read aloud: that it goes on, and that it is done. Why one failed is an alert in the code already. */
import { Equal, Option } from "effect"
import { spoken } from "../data/Time.ts"
import type { Changes } from "../engine/changes.ts"
import type { Made, Run } from "../run/Run.ts"

interface State {
  readonly run: Pick<Run, "broke" | "isMade" | "isReal" | "mode"> | null
  readonly changes: Changes
  /** What was set in the last run that got through. */
  readonly ran: Changes | null
  /** What the run with these values made. */
  readonly made: Option.Option<Pick<Made, "took">>
}

export const sayingOf = ({ changes, made, ran, run }: State): string | undefined => {
  if (run === null || run.broke !== null) {
    return undefined
  }
  if (run.mode === "live") {
    return "Running"
  }
  // A clock that someone moved or stopped stands still as well, and nothing may have run before that.
  if (!run.isMade || ran === null || !Equal.equals(ran, changes)) {
    return undefined
  }
  // How long a run takes that the page plays is made up.
  const took = run.isReal ? Option.flatMapNullishOr(made, (each) => each.took) : Option.none()
  return Option.match(took, { onNone: () => "Done", onSome: (seconds) => `Done in ${spoken(seconds)}` })
}

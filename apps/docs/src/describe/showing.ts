/** The node that a workflow shows its result on. */
import { Array, Option, Record } from "effect"
import type { Api } from "../estimate/settings.ts"

/** The last one that saves, or else that shows, something to look at. */
export const showing = (workflow: Api): Option.Option<string> => {
  const last = (classes: RegExp) =>
    Option.map(
      Array.findLast(Record.toEntries(workflow), ([, { class_type: classType }]) => classes.test(classType)),
      ([id]) => id
    )
  return Option.orElse(last(/^Save(?:Image|Video|WEBM|Animated)/), () => last(/^Preview(?:Image|Any3D)|^SaveGLB/))
}

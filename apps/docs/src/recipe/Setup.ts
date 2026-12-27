/** A recipe as you set it: what runs, and what that costs. */
import { Array, Option, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Cost, Settings } from "../data/Collection.ts"
import type { Doc } from "../data/Doc.ts"
import { lastOf } from "../data/lastOf.ts"
import type { RecipePage, Take } from "../data/RecipePage.ts"
import { type Changes, changed } from "../engine/changes.ts"
import { costWith } from "../estimate/cost.ts"
import { settingsOf } from "../estimate/settings.ts"
import { pricedWith, takesOf } from "../estimate/takes.ts"

export interface Setup {
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly settings: Settings
  readonly cost: Cost
  readonly takes: ReadonlyArray<Take>
}

const fromJson = Schema.decodeOption(Schema.fromJsonString(ApiWorkflow.ApiWorkflow))

/** What ComfyUI runs. The page has it already, as the code that it shows. */
export const workflowOf = lastOf(({ code }: Doc): ApiWorkflow.ApiWorkflow =>
  Option.getOrElse(fromJson(code.json.source), () => ({}))
)

const setup = (page: RecipePage, changes: Changes): Setup => {
  const { doc, recipe, takes } = page
  const own = workflowOf(doc)
  const workflow = changed(own, changes)
  const settings = settingsOf(workflow)
  if (workflow === own) {
    return { workflow, settings, cost: recipe.cost, takes }
  }
  if (recipe.cost.measured !== undefined) {
    return { settings, ...pricedWith({ workflow: own, cost: recipe.cost, takes }, workflow, recipe.task) }
  }
  const cost = costWith(recipe.cost, recipe.task, settingsOf(own), settings)
  const order = Array.map(doc.code.typescript.statements, ({ node }) => node)
  return { workflow, settings, cost, takes: takesOf(workflow, order, cost) }
}

/** What a run would cost with other values. */
export const costOf = (page: RecipePage, changes: Changes): Cost => setup(page, changes).cost

export const setupOf = lastOf((page: RecipePage, changes: Changes) => setup(page, changes))

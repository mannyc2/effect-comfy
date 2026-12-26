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
import { takesOf, takesWith } from "../estimate/takes.ts"

export interface Setup {
  readonly workflow: ApiWorkflow.Nodes
  readonly settings: Settings
  readonly cost: Cost
  readonly takes: ReadonlyArray<Take>
}

const fromJson = Schema.decodeOption(Schema.fromJsonString(ApiWorkflow.Nodes))

/** What ComfyUI runs. The page has it already, as the code that it shows. */
export const workflowOf = lastOf(({ code }: Doc): ApiWorkflow.Nodes =>
  Option.getOrElse(fromJson(code.json.source), () => ({}))
)

const priced = ({ doc, recipe }: RecipePage, changes: Changes) => {
  const own = workflowOf(doc)
  const workflow = changed(own, changes)
  const settings = settingsOf(workflow)
  return {
    workflow,
    settings,
    cost: workflow === own ? recipe.cost : costWith(recipe.cost, recipe.task, settingsOf(own), settings)
  }
}

/** What a run would cost with other values. */
export const costOf = (page: RecipePage, changes: Changes): Cost => priced(page, changes).cost

export const setupOf = lastOf((page: RecipePage, changes: Changes): Setup => {
  const { cost, settings, workflow } = priced(page, changes)
  const order = Array.map(page.doc.code.typescript.statements, ({ node }) => node)
  return {
    workflow,
    settings,
    cost,
    takes:
      cost === page.recipe.cost
        ? page.takes
        : cost.measured === undefined
          ? takesOf(workflow, order, cost)
          : takesWith(page.takes, { workflow: workflowOf(page.doc), cost: page.recipe.cost }, { workflow, cost })
  }
})

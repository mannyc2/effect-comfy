/** The drawing of each guide, by the guide's id. */
import type { Record } from "effect"
import type { Idea } from "./idea.ts"
import { changeAWorkflow } from "./change-a-workflow.ts"
import { followARun } from "./follow-a-run.ts"
import { getStarted } from "./get-started.ts"
import { giveAnAgentAWorkflow } from "./give-an-agent-a-workflow.ts"
import { imagesAndFiles } from "./images-and-files.ts"
import { makeManyPictures } from "./make-many-pictures.ts"
import { runASavedWorkflow } from "./run-a-saved-workflow.ts"
import { sayWhatGoesWhere } from "./say-what-goes-where.ts"
import { severalGpus } from "./several-gpus.ts"
import { shareOneComfyui } from "./share-one-comfyui.ts"
import { showARunInAWebPage } from "./show-a-run-in-a-web-page.ts"
import { stopAndRetry } from "./stop-and-retry.ts"
import { testWithoutAGpu } from "./test-without-a-gpu.ts"
import { whenARunFails } from "./when-a-run-fails.ts"
import { writeAPrompt } from "./write-a-prompt.ts"
import { writeAWorkflow } from "./write-a-workflow.ts"

export const ideas: Record.ReadonlyRecord<string, Idea> = {
  "get-started": getStarted,
  "run-a-saved-workflow": runASavedWorkflow,
  "write-a-workflow": writeAWorkflow,
  "change-a-workflow": changeAWorkflow,
  "say-what-goes-where": sayWhatGoesWhere,
  "write-a-prompt": writeAPrompt,
  "follow-a-run": followARun,
  "images-and-files": imagesAndFiles,
  "when-a-run-fails": whenARunFails,
  "stop-and-retry": stopAndRetry,
  "make-many-pictures": makeManyPictures,
  "share-one-comfyui": shareOneComfyui,
  "show-a-run-in-a-web-page": showARunInAWebPage,
  "several-gpus": severalGpus,
  "give-an-agent-a-workflow": giveAnAgentAWorkflow,
  "test-without-a-gpu": testWithoutAGpu
}

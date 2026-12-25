import { TemplateTools } from "effect-comfy/mcp"
import { workflow } from "./paint.ts"

export const paint = {
  name: "paint",
  source: { _tag: "Inline", workflow },
  settings: {
    description: "Paints a picture.",
    params: {
      prompt: { input: "Prompt.text" },
      width: { input: "Size.width" },
      height: { input: "Size.height" },
      steps: { input: "KSampler.steps" }
    }
  }
} satisfies TemplateTools.TemplateTool

export const Tools = TemplateTools.layer([paint])

---
title: Say what goes where
summary: Give each thing in a picture its box, for FLUX 3, MOSS-Image or Ideogram 4.
search: layout, bounding boxes, bbox, composition, position, language model
section: Workflows in your code
next: write-a-workflow, images-and-files
---

::Result{file="boxes"}

A prompt says what is in a picture. FLUX 3, MOSS-Image and Ideogram 4 can also be told where: they read a list of boxes, each with a few words for what is in it.

Each of them wants that list written its own way. ComfyUI has a node for each that writes it, and all of these nodes take the same list. `PromptElement` is the type of what is in it.

`workflow.ts` paints with FLUX 3 Klein, set up as in ComfyUI's own template, without the language model that expands the prompt there. Its `nodes.ts`, and `comfy.ts`, are those of [Get started](/guides/get-started). The picture on this page was drawn to fit its boxes: no model painted it.

## Put each thing in a box

::Program{file="boxes"}

A box is its top, left, bottom and right, in thousandths of the picture. So it fits a picture of any size. What is behind comes first in the list, and what is in front comes last.

`Flux3LayoutPrompt` writes the boxes after your prompt, and gives you one text for `CLIPTextEncode`. In your prompt, `<obj_2>` stands for the second box, as in "a gull above <obj_2>".

Words to draw have a box too, and say in `desc` how they look:

```ts
import type { PromptElement } from "effect-comfy/workflow"
// ---cut---
const title = {
  type: "text",
  bbox: [60, 250, 160, 750],
  text: "OPEN SEA",
  desc: "white hand-painted capitals"
} satisfies PromptElement.PromptElement
```

## Check boxes from elsewhere

::Program{file="check"}

ComfyUI takes any numbers, and says nothing. In this file the second box has its top and bottom swapped. `PromptElement` is a schema as well as a type, and refuses such a box, or one that goes past the edge.

## Let a language model place things

```ts beside
import { Effect, Schema } from "effect"
import { LanguageModel } from "effect/ai"
import { PromptElement } from "effect-comfy/workflow"

const Layout = Schema.Struct({
  prompt: Schema.String,
  elements: Schema.NonEmptyArray(PromptElement.PromptElement)
})

export const layOut = (request: string) =>
  LanguageModel.generateObject({
    prompt: `Lay out a picture, from back to front: ${request}`,
    schema: Layout
  }).pipe(
    Effect.map(({ value }) => value),
    Effect.retry({ times: 1, while: (error) => error.isRetryable })
  )
```

`prompt` and `elements` are what a layout node takes. The model gets the schema with your request, and the schema says what the four numbers of a box are. An answer with a box that is upside down fails like any other that doesn't fit, and `Effect.retry` asks once more.

Which model it asks is up to the layer you provide, such as Effect's for [OpenAI](https://effect.website/docs/v4/api/ai-openai/OpenAiLanguageModel) or [Anthropic](https://effect.website/docs/v4/api/ai-anthropic/AnthropicLanguageModel). An agent can have `Layout` as the parameters of a `Tool`.

## Use another model

The list stays as it is, and another node writes it.

```ts beside
import type { PromptElement } from "effect-comfy/workflow"
import * as Nodes from "./nodes.ts"

declare const elements: ReadonlyArray<PromptElement.PromptElement>
// ---cut---
const text = Nodes.MOSSImageLayoutPrompt({
  prompt: "a red sailboat on the sea at sunset",
  element: elements,
  width: 1024,
  height: 1024
})
```

```ts beside
import type { PromptElement } from "effect-comfy/workflow"
import * as Nodes from "./nodes.ts"

declare const elements: ReadonlyArray<PromptElement.PromptElement>
// ---cut---
const text = Nodes.ConvertDictionaryToString({
  dictionary: Nodes.BuildJsonPromptIdeogram({
    high_level_description: "a red sailboat on the sea at sunset",
    background: "a calm sea under an orange sky",
    element: elements,
    style: "none"
  })
})
```

MOSS-Image counts in pixels, so its node needs the size of the picture. Ideogram 4 reads its whole prompt as JSON, in which the background has a place of its own.

## Move the boxes by hand

```ts
import { Graph } from "effect-comfy/graph"
import type { PromptElement } from "effect-comfy/workflow"
import * as Nodes from "./nodes.ts"

declare const elements: ReadonlyArray<PromptElement.PromptElement>
// ---cut---
const [, , element] = Nodes.CreateBoundingBoxes({
  width: 1024,
  height: 1024,
  bboxes: Nodes.PrimitiveStringMultiline({
    value: JSON.stringify(elements)
  })
})
const text = Nodes.Flux3LayoutPrompt({
  prompt: "a red sailboat on the sea at sunset",
  element
})
```

In ComfyUI's editor the boxes come from a node of their own, _Create Bounding Boxes_, and it takes your list as text. So this workflow [opens in the editor](/guides/write-a-workflow#open-it-in-the-editor), and once it has run, the boxes are on that node's canvas. Drag one, and the next run has it where you put it.

The node shows its canvas only while _Nodes 2.0_ is on, in the editor's settings.

## What can go wrong

- **`ConversionFailed` for the editor.** A layout node has no place in the editor for a list. Give the list to _Create Bounding Boxes_, as above.
- **Things are not where you said.** Look at the order: top comes before left, and bottom before right. Other tools often write left first, or a width in place of the right edge.
- **A color is missing.** `Flux3LayoutPrompt` leaves out the `color_palette` of an element, so name its colors in `desc`. `BuildJsonPromptIdeogram` leaves out its own `color_palette`, for the whole picture, while `style` is `none`.

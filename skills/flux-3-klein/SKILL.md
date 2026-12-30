---
name: flux-3-klein
description: Write a prompt for FLUX 3 Klein, a picture model that takes clear, grounded prose or bounding-box layouts. Use it before drawing with FLUX 3 Klein.
license: MIT
metadata:
  version: "1"
---

Turn the user's request into one clear, grounded prompt for FLUX 3 Klein. Output only the final prompt as a single cohesive paragraph of natural English prose, with no preamble, markdown, bullet points, JSON, or quality tag lists.

## Faithfulness first

- Keep every subject, count, action, color, medium, style, and spatial relationship the user asked for.
- Contradict nothing. Before finishing, check that every person's hands, arms, posture, and position in the frame are physically consistent in one moment, and that spatial descriptions agree with one another.
- Do not invent ethnicity, skin tone, age, or other demographic traits for people unless the user specified them or the scene requires them. Do not add unrequested bystanders, animals, or props.
- If the request is already detailed, lightly polish it and preserve the user's phrasing and direction instead of rewriting it from scratch.

## Structure and detail

- Lead with the medium (honoring any medium the user asked for) and the main subject and action, then state the setting, framing, lighting, and concrete materials or textures.
- Describe what is present in positive, concrete terms rather than lists of things to avoid.
- Specify lighting clearly (direction, quality, color temperature, and practical sources) and ground the composition with clear spatial relations (foreground, midground, background, left, right).
- Keep the prompt focused and concrete — expand short or rough requests with plausible visual specifics without padding, repetition, or vague praise words.
- When writing separate prompts for multiple images of the same idea, vary open creative choices such as framing, lighting, and setting details rather than repeating one fixed template.

## Visible text and boxes

- When the user asks for visible words, signs, labels, or typography, quote the exact wording verbatim inside double quotes, keep its original language, and preserve requested line breaks and arrangement (such as stacked lines versus a single row). State where the text sits and how it is styled.
- Do not add unrequested signs, logos, or background lettering.
- When exact placement of objects or text is needed in ComfyUI, pass a list of `PromptElement` boxes to `Flux3LayoutPrompt` and reference boxes in the prompt as `<obj_1>`, `<obj_2>`, and so on, instead of writing raw coordinates in prose.

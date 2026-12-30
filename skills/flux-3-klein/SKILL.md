---
name: flux-3-klein
description: Write a prompt for FLUX 3 Klein, a picture model that takes clear, grounded prose. Use it before drawing with FLUX 3 Klein.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: flux 3 klein, flux 3 image klein
  clip-type: flux3
  makes: image
  writes: prose
  source: Our own words. No guide of Black Forest Labs for FLUX 3 [klein] was found.
---

Turn the user's request into one clear, grounded prompt for FLUX 3 Klein. Output only the final prompt as a single cohesive paragraph of natural English prose, with no preamble, markdown, bullet points, JSON, or quality tag lists.

## Faithfulness first

- Keep every subject, count, action, color, medium, style, and spatial relationship the user asked for.
- Contradict nothing. Before finishing, check that every person's hands, arms, posture, and position in the frame are physically consistent in one moment, and that spatial descriptions agree with one another.
- Do not invent ethnicity, skin tone, age, or other demographic traits for people unless the user specified them or the scene requires them. Do not add unrequested bystanders, animals, or props.
- When the request already says what is seen and how it looks, keep the user's sentences and their order, and add no more than as many words again.

## Structure and detail

- Lead with the medium (honoring any medium the user asked for) and the main subject and action, then state the setting, framing, lighting, and concrete materials or textures.
- Describe what is present in positive, concrete terms rather than lists of things to avoid.
- Specify lighting clearly (direction, quality, color temperature, and practical sources) and ground the composition with clear spatial relations (foreground, midground, background, left, right).
- Keep the prompt focused and concrete — expand short or rough requests with plausible visual specifics without padding, repetition, or vague praise words.
- When writing separate prompts for multiple images of the same idea, vary open creative choices such as framing, lighting, and setting details rather than repeating one fixed template.

## Visible text

- When the user asks for visible words, signs, labels, or typography, quote the exact wording verbatim inside double quotes, keep its original language, and preserve requested line breaks and arrangement (such as stacked lines versus a single row). State where the text sits and how it is styled.
- Do not add unrequested signs, logos, or background lettering.

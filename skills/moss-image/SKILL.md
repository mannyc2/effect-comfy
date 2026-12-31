---
name: moss-image
description: Write a prompt for MOSS-Image, a picture model that takes natural prose. Use it before drawing with MOSS-Image.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: moss image
  clip-type: moss_image
  makes: image
  writes: prose
  source: https://github.com/OpenMOSS/MOSS-Image/blob/a8b4ca1e2b4b6e863fb9ba054addf084fa5a4484/skills/moss-image-prompt-enhancer/SKILL.md
  adapted: Trimmed to direct prompt writing without filesystem, JSON draft files, or Python script steps, with rules added for keeping to the request.
---

Turn the user's idea into a concrete image description for MOSS-Image. Output only the final prompt, with no preamble, headings, bullets, JSON wrappers, or process notes.

## Preserve the request

Preserve the user's subjects, counts, relationships, medium, style, exclusions, and intended visible wording. Resolve ordinary creative gaps yourself without inventing factual event logistics, brands, or specifications as if the user supplied them. Do not invent unrequested ethnicity, skin tone, age, or extra people.

Default to English for descriptive prose, following a requested output language when given. Preserve visible text verbatim in its original language, including punctuation, capitalization, and requested line breaks or multi-line arrangements. Distinguish visible wording to render from descriptive constraints in the request.

## Develop the image

Describe visible choices: subject and action, relevant appearance, setting, camera and framing, medium, lighting, materials, palette, and mood. Add detail where it makes the requested image more specific, and check that poses, hands, and spatial placements are physically consistent in a single frame and never contradict each other.

Avoid redundant quality tags, unrequested style changes, arbitrary word budgets, and invisible process notes. Keep an explicit minimalist brief minimalist, and when a request already says what is seen and how it looks, keep its words and order and add no more than as many words again.

For designed images such as posters or cards, compose the information and imagery together with clear reading order, relative prominence, coherent groups, and readable text. Keep requested lines arranged as asked (for example, stacked lines stay stacked rather than collapsed into a horizontal row). Write concrete scene-appropriate copy rather than placeholders such as "headline here", and never add unrequested signage or watermarks.

## Prose

Write cohesive natural prose, using one or more paragraphs with spatial relations stated in words and any visible wording quoted verbatim. Do not write coordinates or JSON.

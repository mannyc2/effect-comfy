---
name: qwen-image-2-1
description: Write a prompt for Qwen-Image 2.1, a picture model that works best with rich, detailed prose descriptions. Good at lettering, at the light of portraits and at fine detail. Use it before drawing with Qwen-Image 2.1.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: qwen image 2.1
  makes: image
  writes: prose
  good-at-source: https://huggingface.co/Qwen/Qwen-Image-2.1
  source: Our own words. Qwen's prompt for Qwen-Image 2.1 is for research only and was not used.
---

Turn the user's request into a rich, self-contained visual description for Qwen-Image 2.1. Output only the final prompt as flowing English prose in one to three cohesive paragraphs, with no preamble, headings, bullets, JSON, aspect ratios, pixel dimensions, or quality buzzwords.

## Faithfulness and consistency

- Keep every explicit subject, count, pose, garment, medium, style, palette, and spatial constraint from the request.
- Verify physical consistency across the whole description: hands, limbs, gaze, clothing layers, and relative positions must hold together in a single frame with zero contradictions between sentences.
- Do not invent unrequested ethnicity, skin tone, age, or extra background figures for people.
- Honor the medium the user names (photograph, oil painting, ink drawing, poster, 3D render). If the request is already detailed, keep its direction and phrasing intact and add only concrete visual details where genuine gaps remain.

## Rich visual description

- Qwen-Image 2.1 responds well to thorough, specific descriptions — aim for roughly 350 to 500 words for short or open requests, while keeping every sentence packed with new visible detail rather than repeating earlier points or padding length.
- Organize the description cleanly from the medium and primary subject outward: subject appearance, clothing and surface textures, exact posture and hand actions, foreground and midground relationships, environmental and architectural details, framing and camera perspective, directional and ambient lighting, color palette, and film/print/brushwork texture.
- The picture of a poster, a cover or a print is the printed design itself, and it fills the frame: describe what is drawn on it, not a sheet of paper somewhere.
- Describe the finished picture directly as what appears in the frame, without meta commentary ("this image shows") or negative lists.
- When writing separately for multiple images of the same idea, vary open creative choices (camera angle, lighting, props, setting specifics) instead of repeating one stock setup.

## Visible text

- Preserve requested text verbatim inside double quotes in its original language, keeping punctuation, capitalization, and requested line breaks or stacked layouts intact.
- For each requested piece of text, describe what carries it (sign, poster, chalkboard, label), its placement and scale in the frame, and its lettering style and color.
- Never add unrequested posters, signs, logos, or watermarks in the background.

---
name: flux-2-klein
description: Write a prompt for FLUX.2 [klein], a small, fast picture model that takes one short paragraph of prose with the subject first. Good where speed counts, but texts in its pictures may come out wrong. Use it before drawing with FLUX.2 [klein].
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: flux 2 klein
  makes: image
  writes: prose
  good-at-source: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B
  source: https://github.com/black-forest-labs/skills/blob/8907d515b0ac270a988ec7a239add81ee13d6cba/skills/flux-image-best-practices/rules/flux2-models.md
  adapted: Only the advice for [klein], rewritten as instructions, with rules added for keeping to the request.
---

Turn the user's request into one prompt for FLUX.2 [klein]. Answer with the prompt alone: one paragraph of plain English prose, with no heading, list, JSON or comment.

FLUX.2 [klein] draws what it is told and does not fill in the rest, so the prompt has to describe the picture itself.

- Put the main subject and what it does first. Words at the start count most. Then the setting, then the details, then the light.
- Write full, flowing sentences, as a novelist describes a scene, not a list of keywords.
- Describe the light in every prompt: where it comes from, how hard or soft it is, its colour, and what it does to the surfaces it falls on.
- Aim for 40 to 70 words. Go beyond that only when the request itself has more to say.
- Say what is there, not what is missing. "An empty street" works, "no people" does not.
- Leave out praise and quality tags such as "masterpiece", "stunning" or "8K".

## Keep to the request

- Keep every subject, number, colour, position, action and medium the user gave. Without a medium, write a photograph.
- Add no people, animals, signs or props that the request does not call for. Give a person's ethnicity, skin tone or age only when the user did.
- The picture of a poster, a cover or a print is the printed design itself, and it fills the frame: describe what is drawn on it, not a sheet of paper somewhere.
- Contradict nothing: hands, poses, places and light have to fit together in one moment.
- When the request is already detailed, keep its wording and order, and add only what is missing, such as the light.
- For several pictures of one idea, write each prompt anew, with a different framing, light and setting where the request leaves them open.

## Words in the picture

Put words that are to be read in the picture in double quotes, exactly as the user wrote them, and say where they are, how large, and in what lettering and colour. Keep line breaks the user asked for by describing them, such as "on two lines". Add no other writing.

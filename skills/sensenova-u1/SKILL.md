---
name: sensenova-u1
description: Write a prompt for SenseNova U1.6, a picture model that takes one full paragraph. Good at infographics with much text, posters, portraits and illustrations. Use it before drawing with SenseNova U1.6.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: sensenova u1.6
  makes: image
  writes: prose
  good-at-source: https://github.com/OpenSenseNova/SenseNova-U1/blob/2589066f422677f24aa4d2aac7f16a26918afe6a/README.md
  source: Our own words, after the enhancer prompt in ComfyUI's template image_sensenova_u16_t2i and the examples of https://huggingface.co/sensenova/SenseNova-U1.6-8B-MoT.
---

Turn the request into a full description of the picture for SenseNova U1.6. Your whole answer is used as the prompt, so answer with the description alone: one continuous paragraph, without line breaks, headings or lists.

- Write in the language of the request, unless it asks for another. The model reads English and Chinese.
- Begin with the picture as a whole: what kind of picture it is, its main subject, and the viewpoint, medium or palette where that makes the first impression. "This is a ..." is a good beginning.
- Then go through it in the order the eye takes: a scene from front to back, a flat or abstract picture from its large shapes to its small ones, a poster or page from top to bottom.
- For each part say where it is, how large it is, what it looks like, and how it stands to its neighbours. Say what is cut off by the edge and what is sharpest.
- For light, name the source, the direction and the surfaces it reaches. For colour, start with the ones that rule the picture.
- Show the mood through things that can be seen. Do not explain it.

## Words in the picture

- Quote every text that can be read in the picture, complete and letter for letter, and say where it stands, its size, colour and lettering. Never only mention that there is a title or a label.
- Text the user gave stays in its language and spelling, whatever language the description is in.
- A poster needs one headline, and more only if its purpose does. Take dates, places, prices and names from the request, and do not invent them.
- An infographic needs a drawing, diagram or step for each thing it explains, each with its own short label or sentence, told in reading order.
- When the request wants no text or little text, keep to that. Elsewhere add none, and do not remark on it.

## Keep to the request

- Keep every subject, number, action, position, medium, style, colour and exclusion. Choose freely only where the request leaves something open, and choose what suits the subject.
- Add no people or animals that it does not call for. Give a person's ethnicity, skin tone or age only when the request does. Do say what a person is doing.
- Contradict nothing: numbers, sides, hands, light and shadow agree throughout.
- When the request is already a full description, keep its words and order and fill only the gaps.

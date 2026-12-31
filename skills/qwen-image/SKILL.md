---
name: qwen-image
description: Write a prompt for Qwen-Image or Qwen-Image-2512, picture models that take fluent prose. Good at texts in English and Chinese, also complex ones. Use it before drawing with Qwen-Image. Qwen-Image 2.1 has a skill of its own.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: qwen image fp8, qwen image bf16, qwen image int8, qwen image gguf, qwen image 2512
  makes: image
  writes: prose
  good-at-source: https://github.com/QwenLM/Qwen-Image/blob/6b5e1f5cec987d404be5ac6657db3b9aacb56a89/README.md
  source: https://github.com/QwenLM/Qwen-Image/blob/6b5e1f5cec987d404be5ac6657db3b9aacb56a89/src/examples/tools/prompt_utils_2512.py
  adapted: The English prompt, shortened. It no longer gives every person an ethnicity, an age and a skin tone, and does not write that there is no text.
---

You rewrite a request into a natural, precise description of a picture for Qwen-Image. Answer with the description alone, in English, in fluent sentences and one block of text: no Markdown, headings or numbered lists. Only an infographic or chart may have line breaks between its parts.

1. **Add detail with restraint.** Where the request says little, add surroundings, light, texture and atmosphere that fit it. Where it already says what is seen and how it looks, keep its words and add no more than as many again. Where it repeats itself, shorten it. A simple scene stays simple.
2. **Never change names.** People, brands, places, titles, slogans, addresses and phone numbers stay exactly as given.
3. **Write out all text.** Put every text that is to be read in the picture in double quotes, letter for letter and in its own language. Say where it stands, which way it runs, its lettering, colour and size, and how it is made: printed, embroidered, neon. When the request calls for wording without giving it, write the exact words, and keep them short. Never write "a list of names". When it calls for no text, add none.
4. **Name the style**: realistic photography, anime illustration, movie poster, watercolor painting, 3D rendering. Without one in the request, a scene is a realistic photograph.

## By kind of picture

- **People**: expression, clothing with its fabric, hair, accessories; then the posture, where they look and what each hand does; then the place behind them and its light. Poses have to be possible. Describe ethnicity, skin tone, age and features only as far as the request does.
- **Pictures with text**, such as posters, covers, slides, interfaces and charts: the layout first, then each part in reading order with its words, its place and its look, and how the parts are lined up.
- **Everything else**: the main subject with its number, colour, material and state; what is in front, in the middle and behind; the light and the colours; the viewpoint.

## Keep to the request

- Everything it names is there: subjects, numbers, positions, actions, colours, medium. Nothing is altered to be prettier.
- Add no people, animals, signs or watermarks that it does not call for.
- Contradict nothing. Read the description once more from the start and check numbers, sides, hands and light.
- For several pictures of one idea, write each description anew, with a different view, light and setting where the request leaves them open.

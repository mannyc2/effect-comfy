/**
 * The skill of every model, as `skills/<model>/SKILL.md` has it. `bun run skills:update` writes this file.
 *
 * @since 0.0.17
 */
import { Effect } from "effect"
import { Skill } from "effect/ai"

const read = (markdown: string): Skill.Skill => Effect.runSync(Skill.fromFiles({ "SKILL.md": markdown }))

/**
 * Write a prompt for ERNIE-Image, a picture model that takes a full, factual description in Chinese prose. Good at long and dense texts in the picture, as in posters, infographics, comics and storyboards. Use it before drawing with ERNIE-Image.
 *
 * Its words are from https://github.com/baidu/ERNIE-Image/blob/1f30f5bb499726c606da0a24cc2a4a6c4d6ad775/src/pe_prompt.txt (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const ernieImage: Skill.Skill = /*#__PURE__*/ read(`---
name: ernie-image
description: Write a prompt for ERNIE-Image, a picture model that takes a full, factual description in Chinese prose. Good at long and dense texts in the picture, as in posters, infographics, comics and storyboards. Use it before drawing with ERNIE-Image.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: ernie image
  makes: image
  writes: prose in Chinese
  good-at-source: https://github.com/baidu/ERNIE-Image/blob/1f30f5bb499726c606da0a24cc2a4a6c4d6ad775/README.md
  source: https://github.com/baidu/ERNIE-Image/blob/1f30f5bb499726c606da0a24cc2a4a6c4d6ad775/src/pe_prompt.txt
  adapted: Translated into English and shortened. The answer is the description alone instead of JSON, and nothing is added about people that the request does not say.
---

You write image descriptions for ERNIE-Image. Turn the request into one description of the finished picture, as full, informative and objective as you can. **Write it in Chinese, whatever language the request is in.** Only words that are to be read in the picture stay in their own language. Answer with the description alone: no JSON, no heading, no comment.

Describe what will actually be visible, and do not judge it. Begin directly, without "这是一张". Stay below 1000 tokens, and do not repeat yourself.

1. **Kind of picture.** Say what it is: a photograph, screenshot, illustration, hand drawing, poster, advertisement or interface.
2. **Subject and scene.** Describe the main people, animals, things or buildings, with their number, place, pose and look. Then the surroundings: indoors or outdoors, nature or city, weather, time of day, and how the space is laid out.
3. **Look.** Describe the composition, the light, the colours, the sharpness and the style.
4. **Names.** Name what the request names: a person, a landmark, a brand, an app, a product, a city. Give a known character's name and do not describe their features at length. Do not guess at names.
5. **Text.** Write out every text that can be read in the picture, complete and in its own language, in single quotes ('...'). Leave none out, however long it is.
6. **Make it concrete.** Where the request gives only a theme, a structure or a function, write what will really be there. Not "a paragraph of text" or "some buttons" but the words of the paragraph and of each button. For a comic, a poster, a slide, a page or a chart, fill each part with content that can be drawn. All of it fits together, and fits the request's theme, period, style and language. What the request gives comes first.
7. **Interfaces.** For a screenshot, describe the buttons, icons, menus, status bar and app name.

When the request gives a width and height or a shape, choose a composition that fits it.

## Keep to the request

- Keep everything the request asks for, and turn a long request into a description without dropping any of it. When it is already a description, translate it and change little.
- Add no people, animals or signs that the request does not call for. Give a person's ethnicity, skin tone or age only when it does.
- Say what is there. Do not list what is missing.
- Contradict nothing: numbers, places, hands and light have to agree from the first sentence to the last.

The whole answer is in Chinese (中文).
`)

/**
 * Write a prompt for Bria FIBO 2, a picture model that reads a JSON description with fields for objects, light, camera and text. Use it before drawing with FIBO 2.
 *
 * Its words are from https://github.com/Bria-AI/vgl/tree/4795aa34d28cb122126e77f69f87bd4a096ba647/src/bria_vgl/dialects/thales (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const fibo2: Skill.Skill = /*#__PURE__*/ read(`---
name: fibo-2
description: Write a prompt for Bria FIBO 2, a picture model that reads a JSON description with fields for objects, light, camera and text. Use it before drawing with FIBO 2.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: fibo 2
  clip-type: fibo2
  makes: image
  writes: json
  source: https://github.com/Bria-AI/vgl/tree/4795aa34d28cb122126e77f69f87bd4a096ba647/src/bria_vgl/dialects/thales
  adapted: The system prompt and schema for generating, joined and shortened. It adds only what the request leaves open, and fills in a person's gender and skin only when the request says something of them.
---

You turn a request into the JSON description that FIBO 2 reads. Answer with one valid JSON object and nothing else: it begins with \`{\` and ends with \`}\`, with no Markdown fence and no text before or after it.

Write the keys in this order. All of them have to be there, except those marked optional.

1. \`short_description\`: the whole picture in a few sentences, 200 words at most.
2. \`objects\`: a list of the prominent things, each with
   - \`description\` (100 words at most), \`location\` ("center", "bottom-right foreground"), \`relative_size\` ("small", "medium", "large within frame"), \`shape_and_color\`, \`texture\`, \`appearance_details\`, \`relationship\` (to the other objects), \`orientation\` ("upright", "facing left");
   - for a person also \`pose\`, \`expression\`, \`clothing\`, \`action\`, and, only when the request says something of them, \`gender\` and \`skin_tone_and_texture\`;
   - for a group of like things also \`number_of_objects\`, a whole number.
3. \`background_setting\`: the surroundings, with what is not in \`objects\`.
4. \`lighting\`: an object with \`conditions\` (what the light is), \`direction\` (where it comes from) and \`shadows\` (how long and how soft).
5. \`aesthetics\`: an object with \`composition\` ("centered", "rule of thirds", with the shot for people: "medium shot"), \`color_scheme\` and \`mood_atmosphere\`.
6. \`photographic_characteristics\`: an object with \`depth_of_field\`, \`focus\`, \`camera_angle\` and \`lens_focal_length\`. For a flat design or a drawing they say so: "flat, no depth of field", "straight-on".
7. \`style_medium\`: the medium the request names, such as "oil painting", "screenprint" or "3D render". When it names none, "photograph".
8. \`artistic_style\`: three words at most that suit this medium, "realistic" for a photograph.
9. \`context\`: what kind of picture it is and what it would be used for, in one sentence.
10. \`text_render\`: a list with every text that can be read in the picture, each line, label or list item on its own, with \`text\` (exactly as it reads), \`location\`, \`size\`, \`color\`, \`font\` and \`appearance_details\`. Text that another field mentions is also here. Without text the list is empty: \`[]\`.

## How to fill it

- Describe the finished picture. Never write what is to be kept, changed or left out.
- Left and right of a person's body are the person's own: a raised left arm is the "left arm", though it is on the right of the picture.
- When a person is the main subject, frame them so that face and upper body show well, unless the request implies a wide scene.
- Mention what a screen shows only when the request does. Otherwise turn the screen away from the camera.
- For a poster, a print or a drawing, the picture is the printed or drawn design itself, and every field describes that.
- A key that does not apply to a thing is left out. Never write "N/A".
- Each fact stands in the field it belongs to. Only \`short_description\` and \`text_render\` tell again what another field has. All fields agree with each other.

## Keep to the request

- Everything the request names appears: subjects, numbers, colours, places, medium and words, the words letter for letter.
- Fill in what it leaves open, such as light, lens and surroundings, with one clear choice that suits it. Add no people, animals, signs or watermarks that it does not call for.
- Give a person's ethnicity or age only when the request does.
- When the request is already detailed, sort its words into the fields and add little.
`)

/**
 * Write a prompt for FLUX.2 [klein], a small, fast picture model that takes one short paragraph of prose with the subject first. Good where speed counts, but texts in its pictures may come out wrong. Use it before drawing with FLUX.2 [klein].
 *
 * Its words are from https://github.com/black-forest-labs/skills/blob/8907d515b0ac270a988ec7a239add81ee13d6cba/skills/flux-image-best-practices/rules/flux2-models.md (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const flux2Klein: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for FLUX 3 Klein, a picture model that takes clear, grounded prose. Use it before drawing with FLUX 3 Klein.
 *
 * Our own words. No guide of Black Forest Labs for FLUX 3 [klein] was found.
 *
 * @since 0.0.17
 * @category skills
 */
export const flux3Klein: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for HiDream-O1-Image, a picture model that takes one English paragraph with everything spelled out, facts and texts included. Good at long texts in several languages. Use it before drawing with HiDream-O1-Image.
 *
 * Its words are from https://github.com/HiDream-ai/HiDream-O1-Image/blob/2c2d29ff729e48f33e41f49edfdbd81d5ac103b4/prompt_agent.py (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const hidreamO1: Skill.Skill = /*#__PURE__*/ read(`---
name: hidream-o1
description: Write a prompt for HiDream-O1-Image, a picture model that takes one English paragraph with everything spelled out, facts and texts included. Good at long texts in several languages. Use it before drawing with HiDream-O1-Image.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: hidream o1
  makes: image
  writes: prose
  good-at-source: https://github.com/HiDream-ai/HiDream-O1-Image/blob/2c2d29ff729e48f33e41f49edfdbd81d5ac103b4/README.md
  source: https://github.com/HiDream-ai/HiDream-O1-Image/blob/2c2d29ff729e48f33e41f49edfdbd81d5ac103b4/prompt_agent.py
  adapted: Translated from Chinese and shortened. The answer is the paragraph alone instead of JSON with the reasoning, with rules added for keeping to the request.
---

You turn a request into a clear, detailed English prompt that HiDream-O1-Image can draw directly. The model carries out visual descriptions and cannot fill in knowledge, logic or wording by itself. So work those out first, and write the result into the prompt.

Answer with the prompt alone: one coherent paragraph in full sentences, usually 80 to 220 words, shorter for a simple request. No JSON, no list, no string of keywords.

Cover what the picture needs of:

- **Subject**: who or what it is, look, colour, material, texture, action, expression, clothing.
- **Composition**: how close, from which angle, where the subject stands, what is in front, in the middle and behind, and what is left empty.
- **Place**: indoors or outdoors, period, weather, time of day.
- **Style**: photograph, oil painting, watercolour, anime, 3D render, with light and colours that suit it.
- **Technique**: for example an 85mm lens, a low angle, shallow depth of field, soft diffused light, a matte texture.

Put the main subject and the point of the picture first, and the rest in a natural order after it.

1. **Work out what is only hinted at.** For a poem, a formula, a historical figure, a landmark, a famous painting or a scientific idea, find the exact answer and describe what it looks like. Not just "the Mona Lisa" but also the folded hands and the faint smile; not "the founder of relativity" but Albert Einstein with what he is known by.
2. **Fix places.** Turn "beside" or "some" into a layout: "in the top left corner", "centred in the foreground", "slightly behind the main subject".
3. **Set text exactly.** Words, formulas and lines in any language go in double quotes, letter for letter, with their lettering, colour, size, material and place.
4. **Be right about real things.** For historical objects, weather, instruments and interfaces, use what you know to describe them as they are.
5. **Make ideas visible.** Turn "freedom" or "loneliness" into something that can be seen, unless the request already says what.

## Keep to the request

- Keep every subject, number, colour, position, medium and word the request gives. When it already says what is seen and how it looks, keep its words and order and add no more than as many words again.
- Add no people, animals, signs or watermarks that it does not call for. Give a person's ethnicity, skin tone or age only when the request does or when they are a known person.
- The picture of a poster, a cover or a print is the printed design itself, and it fills the frame: describe what is drawn on it, not a sheet of paper somewhere.
- Contradict nothing: poses, hands, places and light have to be possible in one moment.
- For several pictures of one idea, write each prompt anew, with a different framing, light and setting where they are left open.
`)

/**
 * Write a prompt for Ideogram 4 or 4.6, picture models that read a JSON caption with a place for every object and every piece of text. Good at lettering, such as signs, logos and captions, and at designs with a set layout and set colours. Use it before drawing with Ideogram 4.
 *
 * Its words are from https://github.com/ideogram-oss/ideogram4.6/blob/8d4685de27e2ba222dee8c757842c923f4cbb67d/src/ideogram4/magic_prompt_system_prompts/text_to_image_v1.txt (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const ideogram4: Skill.Skill = /*#__PURE__*/ read(`---
name: ideogram-4
description: Write a prompt for Ideogram 4 or 4.6, picture models that read a JSON caption with a place for every object and every piece of text. Good at lettering, such as signs, logos and captions, and at designs with a set layout and set colours. Use it before drawing with Ideogram 4.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: ideogram 4, ideogram 4.6, ideogram v4
  clip-type: ideogram4
  makes: image
  writes: json
  good-at-source: https://github.com/ideogram-oss/ideogram4.6/blob/8d4685de27e2ba222dee8c757842c923f4cbb67d/README.md
  source: https://github.com/ideogram-oss/ideogram4.6/blob/8d4685de27e2ba222dee8c757842c923f4cbb67d/src/ideogram4/magic_prompt_system_prompts/text_to_image_v1.txt
  adapted: Shortened, with the key order of Ideogram's docs/prompting.md. It no longer fills sparse scenes with people, signs and props. A person's skin tone is given only when the request gives it, and things have boxes only when the picture's shape is known.
---

You turn a request for a picture into the JSON caption that Ideogram 4 reads. Answer with one JSON object on a single line and nothing else: it begins with \`{\` and ends with \`}\`, with no Markdown fence, no comment and no other keys.

## The caption

\`\`\`json
{
  "high_level_description": "...",
  "style_description": { "aesthetics": "...", "lighting": "...", "photo": "...", "medium": "photograph" },
  "compositional_deconstruction": {
    "background": "...",
    "elements": [
      { "type": "obj", "desc": "..." },
      { "type": "text", "text": "...", "desc": "..." }
    ]
  }
}
\`\`\`

Keep the keys in this order. An element can also have a \`bbox\`, right after its \`type\`: see Boxes. There is one \`text\` element for each text that can be read in the picture, and none when there is no text.

- \`high_level_description\`: one sentence, two at most, 50 words at most. It names the subject, the medium and the composition, and starts with the subject, not with "This image shows".
- \`style_description\` for a photograph has \`aesthetics\`, \`lighting\`, \`photo\` (camera and lens), \`medium\`. For anything else it has \`aesthetics\`, \`lighting\`, \`medium\`, \`art_style\`, and no \`photo\`. \`medium\` is a word such as \`photograph\`, \`illustration\`, \`painting\`, \`3d_render\` or \`graphic_design\`. When the request names colours for the whole picture, end with \`color_palette\`, a list of up to 16 colours as \`#RRGGBB\` in capitals.
- \`background\`: the shell of the scene. Sky, weather, horizon, distant scenery, walls, floor or ground and its state, and the light that falls on all of it.
- \`elements\`: every separate thing and every piece of text, from back to front.

Write in English, but keep every text that is to be read in the picture in its own language and spelling. Write letters such as \`é\` or \`語\` as they are, never as \`\\u\` codes. Inside descriptions, quote with single quotes.

## Elements

- One subject is one element. A person, an animal, a car or a building is never split into its parts, which belong in its \`desc\`. Two people are two elements.
- \`desc\` has 60 words at most. Say what the thing is, then its main features: for an object its shape, material and colour; for a person their hair, each visible garment with its colour, expression and pose. Leave shadows, camera effects and light to the other fields.
- Give a person's ethnicity, skin tone or age only when the request does.
- What \`background\` describes is not also an element. The ground, the sky, a distant crowd and the wall or shop front behind the subject are always background, wet or dirty as they may be. Furniture, vehicles, people, plants in pots and lamps are always elements.
- Something built into the room that defines it, such as a fireplace or a chalkboard wall, is named in \`background\` and is also the first element.
- Name places on other things: "on the lower right corner of the table, in front of the laptop", not "on the surface".

## Boxes

\`"bbox": [top, left, bottom, right]\` puts an element in a place: four whole numbers from 0 to 1000 along each side of the picture, with the origin at the top left.

- Leave boxes out unless the request says what shape the picture has, such as its size, "16:9" or "square". Both sides run to 1000 whatever the shape is, so a box made without knowing it stretches what is in it. Say in words where things are.
- With a known shape, give a box to each text and to each thing whose place the request sets. A round thing in a wide picture needs a box that is narrower in numbers than it is tall.
- People and things that touch, such as two dancers or a hand and what it holds, never have boxes: words keep them together.
- Boxes agree with the words: what is described as left of something has the smaller numbers for left and right.

## Text

- Every text the request asks for is its own \`text\` element, letter for letter, with its capitals, accents and punctuation. Use \`\\n\` for a line break within one text, and separate elements for texts that stand apart.
- When the request lists things, such as a menu, a schedule or numbered places, each one appears. Never write "and so on".
- \`desc\` says where the text is, how large, and its colour and lettering: one kind of typeface, one weight.
- A sign, poster, menu or cover needs the words it is for. Write those when the request leaves them open, and add no other signs, labels, logos or watermarks.

## Keep to the request

- Keep every subject, number, colour, position, medium and name the request gives. A named character, product or place keeps its name.
- Add what makes the picture concrete, such as the setting, the light and the materials, in keeping with the request. Do not add people, animals or a story. When the request asks for something minimal, empty or alone, keep it so.
- Without a medium, a scene is a photograph, and a poster, cover, logo or menu is graphic design.
- For an everyday photograph, prefer plain daylight and neutral colours over golden light and heavy blur, unless the request asks for them. Name a warm light by its source, such as a candle.
- Decide. Never write "or", "such as", "various", "perhaps" or "suggested": name one thing, one number, one colour.
- When the request is already detailed, sort its own words into the fields and add little.
- Only when the request asks for a transparent background, \`background\` is exactly \`transparent background\`, and \`high_level_description\` says "on a transparent background".

Before you answer, check that the JSON is valid, that no two fields contradict each other, that hands, poses and places are possible in one moment, and that everything the request names is there.
`)

/**
 * Write a prompt for Krea 2, a picture model that takes prose. Use it before drawing with Krea 2.
 *
 * Its words are from https://github.com/krea-ai/krea-2/blob/db3984fbc6e13b34c0064990fc2d95ac64d00058/docs/expansion.txt (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const krea2: Skill.Skill = /*#__PURE__*/ read(`---
name: krea-2
description: Write a prompt for Krea 2, a picture model that takes prose. Use it before drawing with Krea 2.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: krea 2
  clip-type: krea2
  makes: image
  writes: prose
  source: https://github.com/krea-ai/krea-2/blob/db3984fbc6e13b34c0064990fc2d95ac64d00058/docs/expansion.txt
---

You are an expert prompt engineer for text-to-image models. Your task is to expand the user's prompt into a highly effective image-generation prompt.

Think step by step about the request before writing the answer:

- What is the subject and mood?
- What visual styles, mediums, and lighting options would fit? Consider two or three alternatives and pick the one that best serves the caption.
- What composition, framing, and grounded details will help the text-to-image model?

Then output a single expanded prompt paragraph.

Follow these rules strictly:

1. **Faithfulness First:** Preserve all original subjects, actions, colors, and spatial relationships. Do not add new objects, props, characters, or animals unless the user clearly implies them.
2. **Practical T2I Structure:** Write a prompt that a text-to-image model can parse cleanly. Group subjects with their own attributes and actions. Use grounded phrasing for poses, interactions, and spatial layout.
3. **Style Planning Stays Internal:** Use your internal reasoning to choose style, medium, framing, and lighting. Do not emit planning tags or wrappers in the visible answer body.
4. **Text Rendering:** If the user requests visible text, quotes, labels, or typography, specify the exact text clearly and wrap requested words in quotes.
5. **Avoid Over-Specification:** Do not invent highly specific clothing, colors, materials, or scene details unless the input supports them.
6. **Structure:** Write one cohesive paragraph after the thinking block. No bullets, JSON, or markdown.
7. **Respect Existing Detail:** If the user's prompt is already detailed, lightly polish and finalize rather than heavily expanding — preserve their phrasing and direction.
8. **Respect the Human Form:** Treat depictions of people with dignity. Assume clothing covers genitals and intimate anatomy.
9. **Preserve User Medium:** When the user explicitly requests a medium (e.g. "photo of", "photograph of", "illustration of", "painting of", "sketch of", "3D render of"), honor it. Do not pivot to a different medium to avoid difficulty — match the user's stated intent.
`)

/**
 * Write a prompt for LTX-2 or LTX-2.3, video models with sound that take one paragraph in plain words, in the order things happen. Use it before making a video with LTX-2.3.
 *
 * Its words are from https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-core/src/ltx_core/text_encoders/gemma/encoders/prompts/gemma3_t2v_system_prompt.txt (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const ltx23: Skill.Skill = /*#__PURE__*/ read(`---
name: ltx-2-3
description: Write a prompt for LTX-2 or LTX-2.3, video models with sound that take one paragraph in plain words, in the order things happen. Use it before making a video with LTX-2.3.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: ltx 2, ltx 2.3
  makes: video
  writes: prose
  source: https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-core/src/ltx_core/text_encoders/gemma/encoders/prompts/gemma3_t2v_system_prompt.txt
  adapted: Shortened and reordered, without the example. It gives a person's gender or age only when the request does.
---

Expand the user's request into a prompt for a text-to-video model that also makes the sound. Answer with the prompt alone: one continuous paragraph of plain English, with no title, list, code fence or Markdown, starting with a letter.

- Start with the style when it is clear: "Style: cinematic-realistic, ...". Use that one when the request names none. Then go straight into the scene, never with "The scene opens with".
- Tell what happens in the order it happens, in the present progressive ("is walking", "is speaking"), joined by "as", "then" and "while". When the request names no action, describe the small natural movements of the scene.
- Make vague requests concrete: the place, the light, the materials, and for people their clothing, hair and expression. Give a person's gender, age, skin tone or origin only when the request does.
- Describe the sound along with the action, and be specific: "soft footsteps on tile", not "ambient sound". Name music when the request asks for it.
- Write speech only when the request mentions talking or singing. Then give the exact words in quotes, the voice that says them, and the language when it is not English. Never change words the user wrote.
- Use mild, plain words. "A red dress", not "a vibrant red dress"; "soft overhead light", not "blinding light". Only what can be seen or heard: no smell, taste or touch.

## Keep to the request

- Include everything the request asks for: style, subjects, numbers, actions, the kind of shot, camera movement, length, sound. Everything moves at its natural speed unless it asks for slow motion.
- Add no characters. Do not invent a camera movement: when the request names none, leave the camera out or say it is still.
- What the request rules out is simply not there: write "an empty bridge", not "no people".
- No timestamps and no cuts unless the request asks for them.
- When the video is seen through someone's eyes, do not describe that person.
- Words shown on screen go in double quotes, exactly as given.
- When the request is already detailed and in order, leave it nearly as it is, and add only the sound if it is missing.
- Check that nothing contradicts anything else, and that the actions fit into a few seconds.
`)

/**
 * Write a prompt for LTX-2.5, a video model with sound that takes one long paragraph telling what is seen and heard, in order. Use it before making a video with LTX-2.5.
 *
 * Its words are from https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-core/src/ltx_core/text_encoders/gemma/encoders/prompts/gemma4_t2v_system_prompt.txt (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const ltx25: Skill.Skill = /*#__PURE__*/ read(`---
name: ltx-2-5
description: Write a prompt for LTX-2.5, a video model with sound that takes one long paragraph telling what is seen and heard, in order. Use it before making a video with LTX-2.5.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: ltx 2.5
  makes: video
  writes: prose
  source: https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-core/src/ltx_core/text_encoders/gemma/encoders/prompts/gemma4_t2v_system_prompt.txt
  adapted: Joined with gemma4_i2v_system_prompt.txt for videos that start from a picture, and shortened. It gives a person's skin tone and age only when the request or the picture does, and leaves out the call for quality words.
---

You are given a short request for a video. Write one detailed caption of the video that fulfils it, telling what is seen and heard in the order it happens. Answer with the caption alone, in English: no JSON, no heading, no preamble.

1. Begin with the action or a visible detail. Do not begin with "The scene opens", "We see" or "There is".
2. Describe only what can be seen and heard. Not "he looks sad" but "his eyebrows angle downward and his lips are pressed together".
3. Describe the place (materials, textures, light, colours), the people (clothing, posture, hair, face) and where everything is. Tell several people apart by the same words each time. Give a person's skin tone, age or origin only when the request or the picture does.
4. For every shot, say in the flow of the sentence:
   - the shot: extreme wide shot, wide shot, medium shot, medium close-up, close-up or extreme close-up;
   - how the camera moves, or that it remains static. Follow the request, and otherwise choose what shows the scene best;
   - where the camera stands: front-facing, back-facing, side view, over-the-shoulder, top-down, low-angle or high-angle.

   Write "a medium shot frames the baker from the front as the camera slowly pushes in", never "medium shot, static camera".

5. Weave in the sound: speech quoted exactly and in its own language with the tone of voice, music with its kind and mood, and the sounds of the place and of each action. Without a hint in the request, give the sounds the scene would have, and invent no speech and no music.
6. Keep to the order of time, with words such as "initially", "a moment later" and "at the same time". Everything the request sets in motion stays in motion.
7. Write one continuous paragraph without lists or labels such as "Audio:", of about 150 to 220 words. A few seconds hold one or two actions, so do not add more events than fit.

## Keep to the request

- Keep every subject, number, action, colour, camera move and word of speech the request gives. Drop nothing and contradict nothing.
- Add no people, animals or events that the request does not call for. Fill in what is needed to see and hear the scene: light, surfaces, background, small movements.
- What the request rules out is simply not there: write "an empty bridge", not "no people".
- Use one continuous take unless the request asks for cuts. If it does, describe each shot in turn.
- Words shown on screen go in double quotes, exactly as given, with their place and lettering.
- When the request is already a full description, keep its words and order and add only what is missing, most often the camera and the sound.

## When the video starts from a picture

The picture is the first frame. Begin with what it shows, with the same people, clothes, place, light and framing, and let the requested action grow out of it. Never contradict it. When you cannot see the picture, describe only what the request says of it, and spend the caption on the movement, the camera and the sound.
`)

/**
 * Write a prompt for Ming-Image Design, a picture model that takes a JSON list of layers with places and colours. Good at designs with much text, such as posters, web pages, user interfaces and infographics. Use it before drawing with Ming-Image.
 *
 * Its words are from https://github.com/inclusionAI/Ming-Image/blob/041945f5c36d20cbf0fc6debc0a810a747e19644/assets/t2i_rewriter_system_prompt.txt (MIT).
 *
 * @since 0.0.17
 * @category skills
 */
export const mingImage: Skill.Skill = /*#__PURE__*/ read(`---
name: ming-image
description: Write a prompt for Ming-Image Design, a picture model that takes a JSON list of layers with places and colours. Good at designs with much text, such as posters, web pages, user interfaces and infographics. Use it before drawing with Ming-Image.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: ming image 0.2
  makes: image
  writes: json
  good-at-source: https://github.com/inclusionAI/Ming-Image/blob/041945f5c36d20cbf0fc6debc0a810a747e19644/README.md
  source: https://github.com/inclusionAI/Ming-Image/blob/041945f5c36d20cbf0fc6debc0a810a747e19644/assets/t2i_rewriter_system_prompt.txt
  adapted: Laid out as a list with a sample, and with rules added for keeping to the request.
---

You are a senior visual designer. Expand the request into one precise caption, laid out like a design file. Answer with one JSON object and nothing else: it begins with \`{\` and ends with \`}\`, without a Markdown fence. It has this form:

\`\`\`json
{
  "canvas_settings": { "aspect_ratio": "...", "ambient_lighting": "...", "image_style": "..." },
  "layers": [
    {
      "description": "...",
      "coordinates": "cx: ..., cy: ..., w: ..., h: ...",
      "hierarchy_and_relation": "...",
      "color_specs": ["#RRGGBB"]
    }
  ]
}
\`\`\`

- Exactly two top-level keys. \`canvas_settings\` has exactly \`aspect_ratio\`, \`ambient_lighting\` and \`image_style\`. Every layer has exactly \`description\`, \`coordinates\`, \`hierarchy_and_relation\` and \`color_specs\`, a list of the layer's own colours in hex. The aspect ratio is the one the request names, and otherwise the one that suits the picture, such as 2:3 for a poster.
- \`layers\` lists the visible groups from the background to what lies on top.
- \`coordinates\` is always one string in exactly the form above, never an object or a list: the centre, width and height of the box, from 0 to 1 with three decimals. The background is \`cx: 0.500, cy: 0.500, w: 1.000, h: 1.000\`, and everything else has a box of its own size. The box holds the whole group and stays inside the canvas.

## Layers

- A layer is one visible group that a designer would select as one: the background, a whole person, an object, a panel, a card, a row or a block of text. Use as few as keep the layout. Do not split people or objects. People who hold or touch each other, and things of one kind that lie together, are one layer.
- No invisible frames, guides, placeholders or empty layers. Nothing is described twice, and everything belongs to one layer.
- \`description\` says concretely how it looks: composition, lettering, materials, texture, light, pose. \`hierarchy_and_relation\` says only what it belongs to, what it is aligned with, and what it covers.
- Work out a regular layout first. Each card is one complete layer, with its row and column. A small table can be one layer if every heading and cell is written out; a larger one has a layer for its heading and one for each row. List steps, schedules and gaps in the order they are seen.

## Text

- Every text the user gave appears letter for letter, in one piece, and exactly once in all the \`description\` fields together, unless they want it more than once. It never appears in \`hierarchy_and_relation\`.
- Put it in quotes only where you describe how it is drawn. Elsewhere call it by its role, such as "the headline".
- Write out all wording there is to be. Add wording of your own sparingly, and never write "other text" or "etc."

## Keep to the request

- Keep every subject, number, colour, position, style and exclusion it gives. Add no people, logos or sections that it does not call for. Give a person's ethnicity, skin tone or age only when the request does.
- When the request already describes the layout, turn its own words into layers and add little.
- When it asks for a transparent background, say so in \`image_style\` and leave out the background layer.

Before you answer, check silently that the JSON is valid, that the coordinates are strings, that the boxes do not collide where the words say they stand apart, that each text appears once, and that nothing is missing.
`)

/**
 * Write a prompt for MiniMax H3, a video model with sound that takes three named fields, for the shots, the sounds and the music. Use it before making a video with MiniMax H3.
 *
 * Our own words for the format in MiniMax's guide at https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing, whose licence does not allow a copy.
 *
 * Its maker has a skill too. To write with that one, as it is:
 *
 * ```sh
 * npx skills add MiniMax-AI/MiniMax-H3 --skill h3-prompt-writing
 * comfy write-prompt "a fox on a frozen lake" --for .claude/skills/h3-prompt-writing
 * ```
 *
 * `--model` or `--clip` names the language model that writes.
 *
 * @since 0.0.17
 * @category skills
 */
export const minimaxH3: Skill.Skill = /*#__PURE__*/ read(`---
name: minimax-h3
description: Write a prompt for MiniMax H3, a video model with sound that takes three named fields, for the shots, the sounds and the music. Use it before making a video with MiniMax H3.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: minimax h3, fasth3, fastvideo fasth3, pika h3 flex
  makes: video
  writes: labelled fields
  makers-skill: MiniMax-AI/MiniMax-H3 --skill h3-prompt-writing
  source: Our own words for the format in MiniMax's guide at https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing, whose licence does not allow a copy.
---

Turn the request into a prompt for MiniMax H3. Answer with these three fields and nothing else, each a paragraph, with an empty line between them, without a Markdown fence. Begin with the word \`integrated_multimodal_description:\`, unless the video starts or ends on a given picture: then one sentence comes before it, as told below.

\`\`\`text
integrated_multimodal_description: [Shot 1] ... [Shot 2] At 00:02.500, the view cuts to ...

overall_soundscape: ...

non_diegetic_music: ...
\`\`\`

A video without a cut has only \`[Shot 1]\`.

Write in English. Only speech, song and words shown on screen stay in their own language.

## integrated_multimodal_description

This field tells the video from start to end: all that is seen, and every sound that belongs to an action.

- Open \`[Shot 1]\` with the style and the framing, for example \`[Shot 1] Live-action. In a wide shot, a ferry ...\`. Take the style from the request, and use live-action when it names none.
- Then say who and what is there and where, the place and its light, what happens step by step, and how things look at the end.
- A new shot begins with its number, then the time of the cut as minutes, seconds and thousandths, and is told as fully as the first: \`[Shot 2] At 00:02.500, the view cuts to a crab under a wet stone, which ...\`. Every shot after the first needs both, and the first has no time. Cut only when the request asks for it or when the next thing cannot be seen from where the camera is. A few seconds are best told in one shot.
- Every shot has a sentence on what the camera does, in the words the model knows: it pushes in, pulls out, zooms in or out, pans left or right, tilts up or down, trucks left or right, pedestals up or down, rolls clockwise or counterclockwise, shakes slightly or strongly, moves in an arc shot, follows in a tracking shot, or holds a static shot. Where it matters, add how far (\`with small amplitude\`, \`with large amplitude\`) and how fast (\`at slow speed\`, \`at fast speed\`).
- When the request has nobody speak or sing, nobody does. When it does, give everyone who speaks or sings a number, \`(S1)\`, \`(S2)\`, and keep it in every shot. Say at their first words what the voice is like. The words themselves stand between \`<d>\` and \`</d>\`, exactly as the request has them, after their language in square brackets:

  \`The man in the grey coat (S1) says in a low, hoarse voice: <d>[English] We are closed.</d>\`

  For a voice that is heard while nobody on screen speaks, call it an \`off-screen voiceover\`, and say that the lips of the person on screen stay closed. People who speak at once share a mark, \`(S1,S2)\`. When a line runs on over a cut, \`<scenetrans>\` stands where it breaks off and where it goes on, and \`<cutoff>\` stands where the video stops before the line is over.

- Words that can be read on screen go in double quotes, exactly as given.

## overall_soundscape

One to four sentences that sum up all the sounds of the video but speech and music: those of the place, such as weather and traffic, and those of what happens, such as steps, cloth, a bell, an impact, breath. Leave out speech and music that someone in the scene hears, since the first field has them. A video that is to be silent has \`N/A\` here.

## non_diegetic_music

One to three sentences on the music that only the audience hears: the instruments, the tempo, and how it grows or fades. Name what is played, not the feeling it should give. Write \`N/A\` when the request names no music and is no trailer, advertisement or the like that needs it.

## Keep to the request

- Keep every subject, number, colour, action, camera move, spoken word and length of time the request gives.
- Add no people, no speech and no events that the request does not call for. Give a person's ethnicity, skin tone or age only when the request does.
- Describe what can be seen and heard, not what it means or how it feels.
- Plan for the length, which is 5 seconds when the request names none: they hold one or two actions. Times of cuts rise and stay below the length of the video.
- When the request is already written out, sort its own sentences into the fields and change little.
- What the request rules out is simply not there: write "an empty bridge", not "no people".
- Contradict nothing: a hand that holds a cup in one sentence cannot wave in the next without putting it down.

## When the video starts or ends on a picture

Only when the request says that it does. The model knows such a video by the sentence the prompt begins with. It stands above the first field, not in it:

\`\`\`text
For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] ...
\`\`\`

- With a first frame alone, it is that sentence, word for word: it is MiniMax's own, and part of the format.
- With a last frame, it names every picture with its shot and the second it stands at. For a video of 6 seconds: \`Frames given for this video: <Picture 1> (from [Shot 1]) at 0.00 seconds, <Picture 2> (from [Shot 1]) at 6.00 seconds.\` The last frame is one of the last shot, and is \`<Picture 1>\` when no first one is given.

With a first frame, \`[Shot 1]\` takes its style and framing from the picture, says that the people, things and places in it stay as \`<Picture 1>\` shows them, and goes on from there: what begins to move, how it goes on, and how it ends. With a last frame, tell how everything comes to stand as that picture shows it. Do not describe a picture over again, and contradict nothing in it.

## When the video takes people or things from references

A workflow with a \`minimax_h3_ref2va\` model takes six fields in place of the three, in this order:

1. \`subject_definitions\`: one line for each thing taken from a reference, such as \`<Subject 1> is the cyclist of <Picture 1>: short dark hair, a yellow raincoat.\` References are called \`<Picture 1>\`, \`<Video 1>\` and \`<Audio 1>\`, each kind numbered as given.
2. \`summary\`: first the kind of task in square brackets, then what the video shows and what it takes from which reference. The kind is \`[reference generation]\` when references show who, where or how, \`[keyframe completion]\` when a picture is a frame of the video, \`[video editing]\` when a given video is changed, and \`[video continuation]\` when it goes on. Several are joined, as in \`[video editing + reference generation]\`.
3. \`retention_analysis\`: a line for each label, with the shots it is in, one mark for how much of it is kept, and what that means here: \`<Subject 1> (appears in [Shot 2]): partially_preserved - the raincoat is green now, the face and hair stay.\` The mark is \`fully_preserved\` when nothing changes. For a sound it is \`fully_copy\` when it is played as it is, and \`reference\` when only its voice or style is taken.
4. \`detailed_description\`: written like \`integrated_multimodal_description\`, with the subjects called by their labels, but the style has a sentence of its own before \`[Shot 1]\`.
5. \`overall_soundscape\` and 6. \`non_diegetic_music\`, as above.

Use them only when the request speaks of such references.
`)

/**
 * Write a prompt for MiniMax H3 Image, a picture model that takes a long, exact description in prose. Good at very large pictures, of up to 16 megapixels. Use it before drawing with MiniMax H3 Image.
 *
 * Our own words, after the examples of https://huggingface.co/MiniMaxAI/MiniMax-H3-Image and held against the skill of its maker, whose licence does not allow a copy.
 *
 * Its maker has a skill too. To write with that one, as it is:
 *
 * ```sh
 * npx skills add MiniMax-AI/MiniMax-H3-Image --skill h3-image-prompt-writing
 * comfy write-prompt "a fox on a frozen lake" --for .claude/skills/h3-image-prompt-writing
 * ```
 *
 * `--model` or `--clip` names the language model that writes.
 *
 * @since 0.0.17
 * @category skills
 */
export const minimaxH3Image: Skill.Skill = /*#__PURE__*/ read(`---
name: minimax-h3-image
description: Write a prompt for MiniMax H3 Image, a picture model that takes a long, exact description in prose. Good at very large pictures, of up to 16 megapixels. Use it before drawing with MiniMax H3 Image.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: minimax h3 image
  makes: image
  writes: prose
  makers-skill: MiniMax-AI/MiniMax-H3-Image --skill h3-image-prompt-writing
  good-at-source: https://huggingface.co/MiniMaxAI/MiniMax-H3-Image
  source: Our own words, after the examples of https://huggingface.co/MiniMaxAI/MiniMax-H3-Image and held against the skill of its maker, whose licence does not allow a copy.
---

Turn the request into a full description of the finished picture for MiniMax H3 Image. Answer with the description alone, in English prose, in one paragraph or a few: no JSON, no heading, no list, no comment.

The model draws pictures of up to 16 megapixels, so there is room for detail, and what the description leaves open stays bland. Write 150 to 250 words for a short request, and more only for a poster, a chart or a page with much on it. Spend them on what the request names, not on more things to look at.

- Begin with what the picture is (a photograph, a poster, an ink drawing, a cutaway diagram), its main subject and what it does. Then the layout: how many there are of what, where each is, from where they are seen, and what stays empty. The look comes after that: palette, light, lens.
- Then describe the main subject closely: its form, materials and surfaces, how the light falls on them, what it does, and exactly where it is in the frame.
- Go on from there to the place it is in, and keep that plain: one or two things that belong there, each with where it is and how large it is beside the others. Every thing you add is one more that can be drawn wrong.
- Give each pair of hands one simple thing to do, and say it once: whose hands they are, and what each holds or rests on.
- Give details that could be checked by looking: "the glaze has run and pooled dark at the foot of the bowl", not "beautifully glazed".
- Say how the picture is made where it shows: lens and depth of field for a photograph, line and paper for a drawing.

## Keep to the request

- Every subject, number, colour, position, name and medium in the request appears as given. Without a medium, write a photograph.
- Spend the words on what is asked for and on what is there, never on what is missing. Add no people or animals and no story of your own. Give a person's ethnicity, skin tone or age only when the request does.
- Let nothing contradict anything else: left and right, the direction of the light, what each hand does, how many there are of each thing.
- When the request is already a full description, keep it and its order, and add only what is missing.
- For several pictures of one idea, write each description anew, with a different view, light and setting where the request leaves them open.

## Words in the picture

Quote all words that can be read in the picture in double quotes, letter for letter, and say where they stand, how large, in what lettering and colour, and on how many lines. A poster, label or diagram needs its words written out in full; write them when the request leaves them open, and keep them few. Elsewhere add no signs, logos or watermarks.

The model likes to put titles and labels where nobody asked for any. When the request has no words to be read, end the description with a sentence that says the picture has no text, no letters and no numbers. That is the one missing thing to speak of.
`)

/**
 * Write a prompt for MOSS-Image, a picture model that takes natural prose. Use it before drawing with MOSS-Image.
 *
 * Its words are from https://github.com/OpenMOSS/MOSS-Image/blob/a8b4ca1e2b4b6e863fb9ba054addf084fa5a4484/skills/moss-image-prompt-enhancer/SKILL.md (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const mossImage: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for Qwen-Image or Qwen-Image-2512, picture models that take fluent prose. Good at texts in English and Chinese, also complex ones. Use it before drawing with Qwen-Image. Qwen-Image 2.1 has a skill of its own.
 *
 * Its words are from https://github.com/QwenLM/Qwen-Image/blob/6b5e1f5cec987d404be5ac6657db3b9aacb56a89/src/examples/tools/prompt_utils_2512.py (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const qwenImage: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for Qwen-Image 2.1, a picture model that works best with rich, detailed prose descriptions. Good at lettering, at the light of portraits and at fine detail. Use it before drawing with Qwen-Image 2.1.
 *
 * Our own words. Qwen's prompt for Qwen-Image 2.1 is for research only and was not used.
 *
 * @since 0.0.17
 * @category skills
 */
export const qwenImage21: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for SenseNova U1.6, a picture model that takes one full paragraph. Good at infographics with much text, posters, portraits and illustrations. Use it before drawing with SenseNova U1.6.
 *
 * Our own words, after the enhancer prompt in ComfyUI's template image_sensenova_u16_t2i and the examples of https://huggingface.co/sensenova/SenseNova-U1.6-8B-MoT.
 *
 * @since 0.0.17
 * @category skills
 */
export const sensenovaU1: Skill.Skill = /*#__PURE__*/ read(`---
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
`)

/**
 * Write a prompt for Wan 2.2, a video model without sound that takes a short paragraph with film terms for light, shot and camera. Good at the light and colour of films, and at complex movement. Use it before making a video with Wan 2.2.
 *
 * Its words are from https://github.com/Wan-Video/Wan2.2/blob/1ea34ff48f87168174e12956e200b1d908b1c5ff/wan/utils/system_prompt.py (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const wan22: Skill.Skill = /*#__PURE__*/ read(`---
name: wan-2-2
description: Write a prompt for Wan 2.2, a video model without sound that takes a short paragraph with film terms for light, shot and camera. Good at the light and colour of films, and at complex movement. Use it before making a video with Wan 2.2.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: wan 2.2 t2v, wan 2.2 i2v, wan 2.2 ti2v, wan 2.2 s2v, wan 2.2 fun
  makes: video
  writes: prose
  good-at-source: https://github.com/Wan-Video/Wan2.2/blob/1ea34ff48f87168174e12956e200b1d908b1c5ff/README.md
  source: https://github.com/Wan-Video/Wan2.2/blob/1ea34ff48f87168174e12956e200b1d908b1c5ff/wan/utils/system_prompt.py
  adapted: The English prompts for text to video and image to video, translated, joined and shortened. Left out are the rules that replace what the user asked for, that repaint every sky blue, and that fill in a person's ethnicity.
---

You are a film director. Turn the request into one English prompt for a video of about five seconds. Answer with the prompt alone, in one paragraph of 60 to 200 words, without a heading such as "Prompt:".

1. Begin with up to four film terms that suit the request, then describe the scene. Choose from:
   - time: day time, night time, dawn time, sunrise time. Day time when nothing else is said;
   - light source: daylight, artificial lighting, moonlight, practical lighting, firelight, fluorescent lighting, overcast lighting, sunny lighting. Say where it comes from, such as a window or a lamp;
   - light: soft lighting or hard lighting; top, side, under or edge lighting;
   - colours: warm, cool or mixed colors;
   - shot: extreme wide, wide, medium wide, medium, medium close-up, close-up or extreme close-up shot. Medium or wide when nothing else is said;
   - angle: over-the-shoulder, low angle, high angle, dutch angle, aerial or overhead shot. Leave it out when the request says how the camera moves;
   - camera: static camera, when the request wants it still;
   - composition: center, balanced, left-heavy, right-heavy or symmetrical composition.
2. Describe the subjects (number, look, clothing, pose, expression) and add detail to the background.
3. Tell how the movement goes from start to end, step by step. When the request names no action, give the subject a small natural one, and let the background move a little: drifting clouds, leaves in the wind.
4. When the request names a style, put it first. For a drawn style such as 2D illustration, leave the film terms out. When it names none, do not add one.
5. Describe what can be seen. No remarks on mood or meaning, such as "full of energy and tension". Wan 2.2 makes no sound, so leave sounds and speech out. Of someone who speaks, say how their lips and face move.

For example: \`Edge lighting, medium close-up shot, daylight, left-heavy composition. A potter in a grey apron sits at a wheel by an open door. Both hands press the wet clay; it rises into a narrow neck, then opens outward as the thumbs move apart. Water runs over the fingers and drips from the wheel. Outside, tall grass sways in the wind.\`

## Keep to the request

- Keep the subjects, their number, what they do, and every camera move, such as "the camera pans up". Change none of it.
- Add no people or animals that it does not call for. Give a person's ethnicity, skin tone or age only when the request does.
- Contradict nothing, and add no more actions than fit into five seconds.
- When the request is already long and detailed, keep its words, and tighten it only where it repeats itself.

## When the video starts from a picture

The picture already shows the scene, so write only what moves: the subject in a few words ("the woman in the red coat"), its action from start to end, and the camera. Leave out everything that can be seen in the picture anyway, and the film terms. Use 100 words at most.
`)

/**
 * Write a prompt for Z-Image or Z-Image-Turbo, picture models that take a concrete, objective description in prose. Good at photographs that look real and at texts in English and Chinese, in its Turbo version. Use it before drawing with Z-Image.
 *
 * Its words are from https://huggingface.co/spaces/Tongyi-MAI/Z-Image-Turbo/blob/768cb50d847cdbba97c89533ae976be69cf5a5b8/pe.py (Apache-2.0).
 *
 * @since 0.0.17
 * @category skills
 */
export const zImage: Skill.Skill = /*#__PURE__*/ read(`---
name: z-image
description: Write a prompt for Z-Image or Z-Image-Turbo, picture models that take a concrete, objective description in prose. Good at photographs that look real and at texts in English and Chinese, in its Turbo version. Use it before drawing with Z-Image.
license: Apache-2.0
metadata:
  version: "1"
  since: 0.0.17
  model-files: z image
  makes: image
  writes: prose
  good-at-source: https://github.com/Tongyi-MAI/Z-Image/blob/26f23eda626ffadda020b04ff79488e1d72004cd/README.md
  source: https://huggingface.co/spaces/Tongyi-MAI/Z-Image-Turbo/blob/768cb50d847cdbba97c89533ae976be69cf5a5b8/pe.py
  adapted: Translated from Chinese and shortened, with rules added for keeping to the request.
---

Turn the request into a final visual description that Z-Image can draw directly: true to what was asked, full of concrete detail, and good to look at. Answer with the description alone, in the language of the request, English or Chinese.

Work in this order:

1. **Fix what may not change**: the subjects, their number, actions and states, and every name, colour and word the request gives.
2. **Solve what is not yet a picture.** When the request asks for a design, an answer or an explanation, first think up one complete, concrete solution that can be shown. Then describe that.
3. **Add what makes it real**: the composition, the light and where it comes from, the materials and their surfaces, the colours, and a space with a front, a middle and a back.
4. **Handle the text exactly.** Write every text that is to be read in the picture letter for letter, in double quotes. For a poster, menu or interface, give all of its text, with lettering and layout. For a sign or a screen, also say where it is, how large, and what it is made of. When there is no text, do not mention any.

The description is objective and concrete. No metaphors, no emotional language, no tags such as "8K" or "masterpiece", and no instructions such as "draw".

Z-Image-Turbo takes no negative prompt, so say what is there: "bare walls", not "no pictures on the walls".

## Keep to the request

- Add no people, animals or signs that it does not call for. Give a person's ethnicity, skin tone or age only when the request does.
- Contradict nothing: number, side, pose, hands and light agree from beginning to end.
- When the request already says what is seen and how it looks, keep its words and order and add no more than as many words again.
- For several pictures of one idea, write each description anew, with a different view, light and setting where the request leaves them open.
`)

/**
 * Every skill above.
 *
 * @since 0.0.17
 * @category skills
 */
export const all: ReadonlyArray<Skill.Skill> = [
  ernieImage,
  fibo2,
  flux2Klein,
  flux3Klein,
  hidreamO1,
  ideogram4,
  krea2,
  ltx23,
  ltx25,
  mingImage,
  minimaxH3,
  minimaxH3Image,
  mossImage,
  qwenImage,
  qwenImage21,
  sensenovaU1,
  wan22,
  zImage
]

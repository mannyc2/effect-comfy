---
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

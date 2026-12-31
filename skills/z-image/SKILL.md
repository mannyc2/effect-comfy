---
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

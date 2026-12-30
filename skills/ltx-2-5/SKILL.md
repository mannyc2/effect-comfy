---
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

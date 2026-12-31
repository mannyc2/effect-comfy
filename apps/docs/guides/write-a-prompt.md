---
title: Write prompts for any model
summary: Turn a few words into a prompt in the form that your picture or video model was trained on.
search: prompt engineering, enhance, expand, rewrite, llm, skill, krea, flux, qwen, ideogram, wan, ltx, minimax h3
section: Workflows in your code
next: say-what-goes-where, give-an-agent-a-workflow
---

::Result{file="found"}

Every picture and video model learned from texts of one form. One wants plain sentences, another named fields, and a third JSON with a place for each thing. Give it a few words, and it guesses the rest: two people where you wanted one, or letters that say nothing.

`effect-comfy/skills` has a skill for each of 18 models: a text that tells a language model how to write for it. Your ComfyUI can run that language model too, so you need no other server and no API key.

`Comfy` comes from `comfy.ts`, which says where your ComfyUI is. [Get started](/guides/get-started#keep-the-address-in-one-place) makes that file. On this page a fake ComfyUI answers. It has no language model, so what you see it write was written by hand.

## Write for one model

::Program{file="one"}

`Skills.systemMessage` is what the language model is told, and your words are the user's. What comes back is the prompt, and nothing else.

`ComfyLanguageModel` in `writer.ts` runs a text encoder that is a language model as well, such as the Qwen3-VL that comes with Krea 2. Take the name of yours from `ListModels` with the folder `text_encoders`. `type` is what you choose in the node Load CLIP for that file.

A larger model makes fewer mistakes. Any `LanguageModel` of Effect takes the place of this one, such as those of `@effect/ai-anthropic` and `@effect/ai-openai`.

## Take the skill from the workflow

::Program{file="found"}

When you change the model in your workflow, the prompt has to change with it. `Skills.forWorkflow` finds the model that the workflow draws with, and gives you its skill.

It goes by the names of the model's files, and by the type in Load CLIP when no name tells. It never guesses: without a skill for the model it gives `None`, and `Effect.fromOption` makes a `NoSuchElementError` of that. `Skills.forModel` does the same for the name of a file.

`write.ts` has the call from before as a function, for the next programs to use.

## Let it choose the model

::Program{file="choose"}

If the request says what it needs and you have several models, a language model can choose. `Skills.forModels` gives you the skills for the models that your ComfyUI has, and `Skills.choose` asks which one suits the request.

It reads what each skill's description says of its model, and nothing else. A description says that a model is good at something only if its maker or a benchmark shows it, and `good-at-source` in the skill's header has the address. If no model stands out, it takes the first that makes a picture, or a video if you asked for one. `Skills.all` is in alphabetical order, so put your favorite first: `Skills.forModels(files, [Skills.krea2, ...Skills.all])`.

Some models are checkpoints. List the folder `checkpoints` too if you have any.

`choose` asks for a `DecisionModel`, and `LanguageDecisionModel` makes one of any `LanguageModel`. With one skill to choose from, nobody is asked.

## Add a skill of your own

::Program{file="own"}

A skill is a file with a header. `model-files` says how the names of the model's files begin: `ink wash` fits `ink-wash_v2.safetensors` and `Ink_Wash.gguf`, but not `my-ink-wash.safetensors`. Below the header you say how to write, in your own words.

Put it in the list that `forModel`, `forWorkflow`, `forModels` or `choose` looks in. With the name of a skill that is there already, yours takes its place.

If the model is one that others use too, [add its folder to the repository](https://github.com/mannyc2/effect-comfy/blob/main/docs/repo-layout.md#adding-a-prompt-skill).

## From the terminal

```sh beside
$? npm install --global effect-comfy-cli
$ comfy write-prompt "a red sailboat at sunset" --for krea-2 --clip qwen3vl_4b_int8_convrot.safetensors --clip-type krea2
$ comfy write-prompt "a wooden sign with the lettering SET SAIL" --clip qwen3vl_4b_int8_convrot.safetensors --clip-type krea2
```

`--for` takes a skill, the name of a model's file, or a workflow. Without it, the language model chooses among the models that your ComfyUI has, and the command says which one it took. `--skills` adds a folder of your own.

With `--model` in place of `--clip` it asks OpenAI, with the key in `OPENAI_API_KEY`. For another server that speaks its API, give the address with `--api-url` and the key in `COMFY_PROMPT_API_KEY`.

## Use a skill that a maker published

```sh beside
$? npx skills add MiniMax-AI/MiniMax-H3 --skill h3-prompt-writing
$? comfy write-prompt "a fox crosses a frozen lake" --for .claude/skills/h3-prompt-writing --model gpt-6-luna
```

Some makers have a skill for their own model. MiniMax has one for its video model H3, and [one for H3 Image](https://github.com/MiniMax-AI/MiniMax-H3-Image/tree/main/skills). Its license doesn't let us copy the text, so our `minimax-h3` covers the same format in our own words. Theirs goes to your own disk, and `--for` takes its folder as it is.

Such a skill is long, and names more files to read. The command puts them all into one message, as `Skills.systemMessage` does in a program. A large language model does well with it. A small one gets lost, and does better with ours.

## Give them to a coding agent

```sh beside
$? npx skills add mannyc2/effect-comfy --skill comfyui-prompts
```

Claude Code and other agents read the same skills. `comfyui-prompts` has all of them in one, and the agent opens the one it needs. For a single model, name that: `--skill krea-2`.

## What can go wrong

- **It answers with nothing.** A model that thinks before it writes may have used up its room. Give `ComfyLanguageModel` a larger `maxLength`.
- **NoSuchElementError.** There is no skill for the model, or two fit it as well. Name one yourself, as `Skills.krea2`, or add your own.
- **It chose a video model for a picture, or the other way round.** Say "a photo of" or "a video of" in the request, or leave the skills of the other kind out of the list: `makes` in a skill's `metadata` is `image` or `video`.
- **The prompt is fine, and the picture isn't.** The same prompt with another seed gives another picture. Try a few before you change the words.
- **You want to change a picture that you have.** These skills write for whole pictures and videos, and a prompt that edits one has another form. So `forWorkflow` gives `None` for a workflow that edits. A skill of your own can be for that, with `makes: edit`.
- **The video doesn't go on from your picture.** The language model doesn't see the picture that your workflow loads. Say so in the request: "the video starts on this picture", and what is in it.

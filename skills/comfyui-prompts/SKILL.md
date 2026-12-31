---
name: comfyui-prompts
description: Write the prompt of a ComfyUI workflow in the form its model reads, which differs from model to model. Use it before you write or improve a prompt for a picture or a video in ComfyUI. Covers ERNIE-Image; Bria FIBO 2; FLUX.2 [klein]; FLUX 3 Klein; HiDream-O1-Image; Ideogram 4 or 4.6; Krea 2; LTX-2 or LTX-2.3; LTX-2.5; Ming-Image Design; MiniMax H3; MiniMax H3 Image; MOSS-Image; Qwen-Image or Qwen-Image-2512; Qwen-Image 2.1; SenseNova U1.6; Wan 2.2; Z-Image or Z-Image-Turbo.
license: MIT, and those in NOTICE
metadata:
  version: "1"
---

# Prompts for the models of ComfyUI

Every model was trained on prompts of one form: plain prose, film terms, named fields, or JSON with a place for each thing. Find out which model the workflow uses, read the reference for it, and write the prompt as it says.

## 1. Find the model

Look for the node that loads the model that makes the picture or video:

- In the API format (`{"3": {"class_type": ...}}`) it is `unet_name` of a `UNETLoader` or `ckpt_name` of a `CheckpointLoaderSimple`.
- In the editor's format (`nodes` and `links`) the file's name is in that loader's `widgets_values`, often in a subgraph under `definitions`.
- A PNG that ComfyUI saved holds its workflow in the text chunks `prompt` and `workflow`.
- A partner node, which runs a model on its maker's servers, names it in its `model` input or its title.

A LoRA, a VAE, an upscaler and a text encoder are not the model.

Then find its row. Compare the file's name with the second column word by word, from the beginning. Capitals, `-`, `_`, `.` and spaces do not count, so `krea2_turbo_fp8.safetensors` begins with `krea 2`. A number that goes on is another version: `krea2.5` is not `krea 2`. When several rows fit, the one with the most words is right.

When no name fits, as with someone's own finetune, compare the `type` of the workflow's `CLIPLoader` with the third column.

When that fits nothing either, there is no reference for the model. Do not take the one of a similar model. Say so, and write clear prose that keeps to the request.

The references are for whole pictures and videos. A model that is given a picture to change (`TextEncodeQwenImage21` with an image, `ReferenceLatent`, a partner node named `Edit`) reads what to change instead: say that in plain sentences, and what stays as it is.

| Reference | Model file begins with | `CLIPLoader` type | Makes | Prompt is |
| --- | --- | --- | --- | --- |
| [ERNIE-Image](references/ernie-image.md) | `ernie image` |  | image | prose in Chinese |
| [Bria FIBO 2](references/fibo-2.md) | `fibo 2` | `fibo2` | image | json |
| [FLUX.2 [klein]](references/flux-2-klein.md) | `flux 2 klein` |  | image | prose |
| [FLUX 3 Klein](references/flux-3-klein.md) | `flux 3 klein`, `flux 3 image klein` | `flux3` | image | prose |
| [HiDream-O1-Image](references/hidream-o1.md) | `hidream o1` |  | image | prose |
| [Ideogram 4 or 4.6](references/ideogram-4.md) | `ideogram 4`, `ideogram 4.6`, `ideogram v4` | `ideogram4` | image | json |
| [Krea 2](references/krea-2.md) | `krea 2` | `krea2` | image | prose |
| [LTX-2 or LTX-2.3](references/ltx-2-3.md) | `ltx 2`, `ltx 2.3` |  | video | prose |
| [LTX-2.5](references/ltx-2-5.md) | `ltx 2.5` |  | video | prose |
| [Ming-Image Design](references/ming-image.md) | `ming image 0.2` |  | image | json |
| [MiniMax H3](references/minimax-h3.md) | `minimax h3`, `fasth3`, `fastvideo fasth3`, `pika h3 flex` |  | video | labelled fields |
| [MiniMax H3 Image](references/minimax-h3-image.md) | `minimax h3 image` |  | image | prose |
| [MOSS-Image](references/moss-image.md) | `moss image` | `moss_image` | image | prose |
| [Qwen-Image or Qwen-Image-2512](references/qwen-image.md) | `qwen image fp8`, `qwen image bf16`, `qwen image int8`, `qwen image gguf`, `qwen image 2512` |  | image | prose |
| [Qwen-Image 2.1](references/qwen-image-2-1.md) | `qwen image 2.1` |  | image | prose |
| [SenseNova U1.6](references/sensenova-u1.md) | `sensenova u1.6` |  | image | prose |
| [Wan 2.2](references/wan-2-2.md) | `wan 2.2 t2v`, `wan 2.2 i2v`, `wan 2.2 ti2v`, `wan 2.2 s2v`, `wan 2.2 fun` |  | video | prose |
| [Z-Image or Z-Image-Turbo](references/z-image.md) | `z image` |  | image | prose |

## 2. Write the prompt

Read only that reference. It speaks to the one who writes the prompt, so follow it as your own instructions, with what the user asked for as the request. Put exactly the text it tells you to answer with into the workflow, in the node that takes the prompt, and nothing around it.

For several pictures, write a new prompt for each.

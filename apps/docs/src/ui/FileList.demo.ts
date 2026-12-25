import { code, demo } from "../design/demo.ts"
import { FileList, type ListedFile } from "./FileList.ts"

export const FileListDemo = demo<ListedFile>({
  name: "FileList",
  says: "Files that someone needs, under the folders they go in. A name is never cut, since its end says which file it is.",
  code: code`FileList(h, [
  {
    folder: "models/diffusion_models",
    name: "z_image_turbo_bf16.safetensors",
    href: "https://huggingface.co/…",
    note: "12 GB"
  },
  …
])`,
  view: (h) =>
    FileList(h, [
      {
        folder: "models/diffusion_models",
        name: "z_image_turbo_bf16.safetensors",
        href: "https://huggingface.co/Comfy-Org/z_image_turbo",
        note: "12 GB"
      },
      { folder: "models/text_encoders", name: "qwen_3_4b.safetensors", note: "8 GB" },
      { folder: "models/vae", name: "ae.safetensors", note: "335 MB" }
    ]),
  isWide: true,
  props: {
    name: "The file.",
    folder: "Where it goes. Files with the same one are together.",
    href: "Where to get it.",
    note: "How large it is, or another fact that fits beside its name.",
    says: "What it is for, or how it is, in a sentence.",
    tone: "Colors that sentence: `good` where the file is there, `wrong` where it is missing."
  }
})

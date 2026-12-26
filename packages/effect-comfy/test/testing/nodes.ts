/** Nodes for the prompts of these tests, as `/prompt` takes them. */

export const node = (classType: string, inputs: Readonly<Record<string, unknown>> = {}) => ({
  class_type: classType,
  inputs
})

export const load = (image: string) => node("LoadImage", { image })

/** Saves the first output of the node `source`. */
export const save = (source: string, prefix = "pic") =>
  node("SaveImage", { images: [source, 0], filename_prefix: prefix })

/** Loads an image, as node 1, and saves it, as node 2. */
export const loadAndSave = (image: string) => ({ "1": load(image), "2": save("1") })

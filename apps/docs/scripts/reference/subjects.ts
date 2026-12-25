/** What each procedure is about, in the order that a page lists them. */
import { Array, Option } from "effect"

export const subjects: ReadonlyArray<{ readonly name: string; readonly procedures: ReadonlyArray<string> }> = [
  { name: "Running a workflow", procedures: ["Run", "QueuePrompt", "WatchPrompt", "Interrupt", "FreeMemory"] },
  { name: "Templates", procedures: ["RunTemplate", "DescribeTemplate", "SearchTemplates", "ListTemplates"] },
  { name: "The queue", procedures: ["GetQueue", "QueueStatus", "CancelQueued", "ClearQueue"] },
  { name: "Finished jobs", procedures: ["GetJob", "ListJobs", "GetHistory", "DeleteHistory", "ClearHistory"] },
  { name: "Images and files", procedures: ["GetImage", "GetImageStream", "UploadImage", "UploadMask"] },
  {
    name: "Nodes and models",
    procedures: [
      "SearchNodes",
      "SuggestNodes",
      "GetObjectInfo",
      "GetNodeReplacements",
      "ListModelFolders",
      "ListModels",
      "GetModelMetadata",
      "ListEmbeddings"
    ]
  },
  {
    name: "Saved workflows",
    procedures: ["ListWorkflows", "GetWorkflow", "SaveWorkflow", "MoveWorkflow", "DeleteWorkflow"]
  },
  {
    name: "Assets",
    procedures: [
      "ListAssets",
      "GetAsset",
      "GetAssetContent",
      "GetAssetContentStream",
      "HasAssetHash",
      "UploadAsset",
      "CreateAssetFromHash",
      "UpdateAsset",
      "DeleteAsset",
      "ListAssetTags",
      "RefineAssetTags",
      "AddAssetTags",
      "RemoveAssetTags"
    ]
  },
  { name: "The server", procedures: ["GetSystemStats", "GetFeatures", "Events", "SubscribeLogs"] },
  {
    name: "The backends of a pool",
    procedures: [
      "ListBackends",
      "WatchBackends",
      "GetClusterSystemStats",
      "ClusterEvents",
      "DrainBackend",
      "UndrainBackend",
      "ResetCircuit"
    ]
  },
  {
    name: "The queues of a pool",
    procedures: ["GetClusterQueue", "ClusterQueueStatus", "GetClusterHistory", "LocatePrompt"]
  }
]

export const subjectOf = (procedure: string): Option.Option<string> =>
  Option.map(
    Array.findFirst(subjects, ({ procedures }) => Array.contains(procedures, procedure)),
    ({ name }) => name
  )

/** Those of these procedures that no subject above has. */
export const withoutSubject = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(names, (name) => Option.isNone(subjectOf(name)))

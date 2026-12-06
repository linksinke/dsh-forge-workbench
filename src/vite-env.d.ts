/// <reference types="vite/client" />

interface ImportMetaEnv {
  // 环境变量：VITE_DSH_PREVIEW_ROOT 指定预览根目录，默认为当前工作区路径下的 `preview` 子目录。
  readonly VITE_DSH_PREVIEW_ROOT?: string
  // 环境变量：VITE_DSH_WORKSPACE_PATH_KEY 指定工作区路径的键名，默认为 `workspace`。
  readonly VITE_DSH_WORKSPACE_PATH_KEY?: string
  // 环境变量：VITE_DSH_SCENES_PATH_KEY 指定场景路径的键名，默认为 `scenes`。
  readonly VITE_DSH_SCENES_PATH_KEY?: string
  // 环境变量：VITE_DSH_PROJECTS_PATH_KEY 指定项目路径的键名，默认为 `projects`。
  readonly VITE_DSH_PROJECTS_PATH_KEY?: string
  // 环境变量：VITE_DSH_LEGACY_PROJECT_NAMESPACE 指定旧版项目命名空间，默认为 `legacy`。
  readonly VITE_DSH_LEGACY_PROJECT_NAMESPACE?: string
}

interface ImportMeta {
  // 环境变量集合
  readonly env: ImportMetaEnv
}

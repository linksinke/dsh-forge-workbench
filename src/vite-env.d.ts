/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DSH_PREVIEW_ROOT?: string
  readonly VITE_DSH_WORKSPACE_PATH_KEY?: string
  readonly VITE_DSH_SCENES_PATH_KEY?: string
  readonly VITE_DSH_PROJECTS_PATH_KEY?: string
  readonly VITE_DSH_LEGACY_PROJECT_NAMESPACE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

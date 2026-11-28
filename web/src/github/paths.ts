import { PAGES } from "../app/navigation";

/** 設定 › 連線, where the GitHub connections live (design/redesign/ia.md). */
export const SETTINGS_PATH = PAGES.settings.path;
export const CONNECTIONS_PATH = `${SETTINGS_PATH}/connections`;
/** 新增專案 › 挑選 GitHub 倉庫 (ticket 048.2). The import that follows it is ticket 049. */
export const PICK_REPO_PATH = `${PAGES.projects.path}/new/github`;

export { CALLBACK_PATH } from "./api";

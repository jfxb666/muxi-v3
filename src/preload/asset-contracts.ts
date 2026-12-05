/**
 * 素材类 IPC 的**入参**契约（纯类型、无 import，理由见 `ipc-contracts.ts`）。
 *
 * handler 一侧早已用具名 schema（`importAssetSchema` / `projectIdSchema` / `assetIdSchema`），
 * 缺的是界面这一侧的引用——它仍在 preload 与 `global.d.ts` 里各写一份内联形状（§25.162）。
 */

export interface AssetImportInput {
  projectId: string;
  filePath: string;
}

export interface AssetProjectInput {
  projectId: string;
}

export interface AssetRefInput {
  assetId: string;
}

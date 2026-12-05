/**
 * 项目类 IPC 的**入参**契约（纯类型，无 import）。
 *
 * 与 `delivery-ipc.ts` 同样的理由：`global.d.ts` 与测试要引用它，而 preload 的 tsconfig
 * rootDir 限制不允许 import 带依赖的模块（`src/shared/schemas/ipc.ts` 引了 zod）。
 *
 * 这里只描述形状，真正的校验仍在 `createProjectSchema` / `applyRelocationSchema` 等 zod 上；
 * `tests/ipc-input-projects.test.ts` 用 `z.input<typeof schema>` 做逐字段编译期比对，
 * 任何一边改了字段而另一边没跟上都会编译失败（§25.159）。
 */

export interface ProjectCreateInput {
  name: string;
  rootPath: string;
  rightsConfirmed: true;
  rightsScope?: string;
}

export interface ProjectIdInput {
  projectId: string;
}

export interface ProjectRenameInput {
  projectId: string;
  newName: string;
}

export interface ProjectRelinkInput {
  projectId: string;
  rootPath: string;
}

export interface ProjectRelocationPlanInput {
  projectId: string;
  rootPath: string;
}

export type RelocationEntryStatus = "relocatable" | "outside_root" | "no_relative_path";

export interface RelocationEntryInput {
  assetId: string;
  oldPath: string;
  relativePath: string | null;
  status: RelocationEntryStatus;
}

export interface RelocationPlanInput {
  projectId: string;
  oldRoot: string;
  newRoot: string;
  generatedAt: string;
  digest: string;
  entries: RelocationEntryInput[];
}

export interface ProjectApplyRelocationInput {
  projectId: string;
  plan: RelocationPlanInput;
  confirmation: "确认迁移素材路径";
}

export interface ProjectDeleteInput {
  projectId: string;
}

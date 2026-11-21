const FS_REASONS: Record<string, string> = {
  EACCES: "权限不足，请检查文件夹权限或换一个位置",
  EPERM: "权限不足，请检查文件夹权限或换一个位置",
  ENOSPC: "磁盘空间不足，请清理空间后重试",
  ENOENT: "路径不存在，请重新选择",
  ENOTDIR: "路径中包含的不是文件夹",
  EISDIR: "目标是一个文件夹，不能当作文件写入",
  EBUSY: "文件正被其他程序占用，请关闭后重试",
  EROFS: "磁盘为只读，无法写入",
  EEXIST: "目标已存在，请重试或换一个位置",
  EMFILE: "打开的文件过多，请关闭其他程序后重试",
  ENFILE: "打开的文件过多，请关闭其他程序后重试",
};

export function fsFailureReason(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return (code && FS_REASONS[code]) || "文件系统操作失败，请检查磁盘和权限后重试";
}

export function actionableFsError(err: unknown, action: string): Error {
  return new Error(`${action}：${fsFailureReason(err)}。`);
}

import fs from "node:fs";

export function quarantineRenderArtifacts(outputPath: string): string | null {
  try {
    if (fs.existsSync(outputPath + ".partial")) fs.unlinkSync(outputPath + ".partial");
  } catch { /* keep the retry going; a locked partial will fail the render explicitly */ }
  if (!fs.existsSync(outputPath)) return null;

  let backupPath = `${outputPath}.previous`;
  let counter = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = `${outputPath}.previous-${counter}`;
    counter++;
  }
  fs.renameSync(outputPath, backupPath);
  return backupPath;
}

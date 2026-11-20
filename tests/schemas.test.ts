import { describe, it, expect } from "vitest";
import {
  createProjectSchema, createClipSchema, importAssetSchema, startRenderSchema,
} from "../src/shared/schemas/ipc";

describe("IPC schemas", () => {
  it("accepts valid project creation", () => {
    const result = createProjectSchema.safeParse({ name: "测试", rootPath: "C:\\videos", rightsConfirmed: true });
    expect(result.success).toBe(true);
  });

  it("rejects empty project name", () => {
    const result = createProjectSchema.safeParse({ name: "", rootPath: "C:\\videos" });
    expect(result.success).toBe(false);
  });

  it("requires explicit rights confirmation", () => {
    expect(createProjectSchema.safeParse({ name: "测试", rootPath: "C:\\videos" }).success).toBe(false);
    expect(createProjectSchema.safeParse({ name: "测试", rootPath: "C:\\videos", rightsConfirmed: false }).success).toBe(false);
  });

  it("rejects invalid clip timecode", () => {
    expect(createClipSchema.safeParse({
      projectId: "550e8400-e29b-41d4-a716-446655440000",
      assetId: "550e8400-e29b-41d4-a716-446655440001",
      startMs: -1,
      endMs: 5000,
    }).success).toBe(false);

    expect(createClipSchema.safeParse({
      projectId: "550e8400-e29b-41d4-a716-446655440000",
      assetId: "550e8400-e29b-41d4-a716-446655440001",
      startMs: 5000,
      endMs: 0,
    }).success).toBe(false);
  });

  it("rejects invalid uuid in import", () => {
    expect(importAssetSchema.safeParse({ projectId: "not-a-uuid", filePath: "C:\\v.mp4" }).success).toBe(false);
  });

  it("accepts valid render start", () => {
    expect(startRenderSchema.safeParse({ clipId: "550e8400-e29b-41d4-a716-446655440000" }).success).toBe(true);
  });
});


import { z } from "zod";

export const candidateSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
  sceneIds: z.array(z.number().int().positive()).max(50).default([]),
  reason: z.string().min(1),
  confidence: z.enum(["high", "medium", "low"]),
  riskFlags: z.array(z.string()).default([]),
}).refine((c) => c.endMs > c.startMs, { message: "endMs must be greater than startMs" });

export const analysisResponseSchema = z.object({
  summary: z.string().default(""),
  candidates: z.array(candidateSchema).min(1).max(20),
});

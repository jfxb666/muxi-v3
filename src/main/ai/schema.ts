import { z } from "zod";

export const candidateSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
  sceneIds: z.array(z.number().int().positive()).max(50).default([]),
  reason: z.string().min(1),
  confidence: z.enum(["high", "medium", "low"]),
  riskFlags: z.array(z.string()).default([]),
}).refine((c) => c.endMs > c.startMs, { message: "endMs must be greater than startMs" });

const confidenceSchema = z.enum(["high", "medium", "low"]);
const sceneRefs = z.array(z.number().int().positive()).max(30).default([]);

export const storyGraphSchema = z.object({
  entities: z.array(z.object({
    key: z.string().min(1).max(64),
    entityType: z.enum(["person", "place", "organization", "object", "unknown"]),
    name: z.string().min(1).max(100),
    aliases: z.array(z.string().max(100)).max(12).default([]),
    description: z.string().max(500).default(""),
    confidence: confidenceSchema,
    sceneIds: sceneRefs,
  })).max(40).default([]),
  relations: z.array(z.object({
    subjectKey: z.string().min(1).max(64),
    objectKey: z.string().min(1).max(64),
    relationType: z.string().min(1).max(80),
    description: z.string().max(500).default(""),
    confidence: confidenceSchema,
    sceneIds: sceneRefs,
  })).max(60).default([]),
  events: z.array(z.object({
    key: z.string().min(1).max(64),
    title: z.string().min(1).max(160),
    eventType: z.string().max(80).default("plot"),
    description: z.string().max(1000).default(""),
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(1),
    participantKeys: z.array(z.object({
      entityKey: z.string().min(1).max(64),
      role: z.string().max(80).default("participant"),
    })).max(20).default([]),
    confidence: confidenceSchema,
    sceneIds: sceneRefs,
  }).refine((event) => event.endMs > event.startMs, { message: "event endMs must be greater than startMs" })).max(80).default([]),
  eventLinks: z.array(z.object({
    fromKey: z.string().min(1).max(64),
    toKey: z.string().min(1).max(64),
    linkType: z.enum(["causes", "precedes", "enables", "reveals", "contradicts", "related"]),
    description: z.string().max(500).default(""),
    confidence: confidenceSchema,
    sceneIds: sceneRefs,
  })).max(100).default([]),
  threads: z.array(z.object({
    threadType: z.enum(["conflict", "emotion", "suspense"]),
    title: z.string().min(1).max(160),
    description: z.string().max(800).default(""),
    eventKeys: z.array(z.object({
      eventKey: z.string().min(1).max(64),
      role: z.string().max(80).default("develops"),
    })).max(40).default([]),
    confidence: confidenceSchema,
    sceneIds: sceneRefs,
  })).max(30).default([]),
});

export const analysisResponseSchema = z.object({
  summary: z.string().default(""),
  candidates: z.array(candidateSchema).min(1).max(20),
  storyGraph: storyGraphSchema.default({ entities: [], relations: [], events: [], eventLinks: [], threads: [] }),
});

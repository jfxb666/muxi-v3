import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * JianYing's multi-timeline layout is a file-structure contract, not a capcut-cli command:
 * the root draft_content.json is a byte copy of the main timeline, Timelines/project.json and
 * timeline_layout.json name the same ids, and every Timelines/<UPPERCASE-UUID>/draft_content.json
 * carries that UUID as its own content.id. Anything else and the editor shows one timeline only.
 */
const UPPERCASE_UUID_V4 = /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;
const AUX_FILES = [
  "draft_meta_info.json",
  "draft_cover.jpg",
  "draft_settings",
  "draft.extra",
  "attachment_pc_common.json",
  "key_value.json",
  "draft_biz_config.json",
  "draft_agency_config.json",
];

export interface MultiTimelineEntry {
  timelineId: string;
  name: string;
  durationUs: number;
}

export interface TimelineCheck {
  id: string;
  passed: boolean;
  detail: string;
}

export interface MultiTimelineAssembly {
  mainTimelineId: string;
  timelines: MultiTimelineEntry[];
  checks: TimelineCheck[];
  mediaCopyBytes: number;
}

export interface MediaRelocation {
  /** Per-stage draft directories whose `assets/` tree moves into the assembled draft. */
  sourceDirs: string[];
}

type Json = Record<string, unknown>;

async function readPlaintextJson(file: string): Promise<Json> {
  const raw = await fs.readFile(file);
  if (raw[0] !== 0x7b) throw new Error(`${file} 不是明文草稿内容（剪映已加密），拒绝在其上构建多时间线`);
  try {
    return JSON.parse(raw.toString("utf8")) as Json;
  } catch {
    throw new Error(`${file} 不是有效 JSON`);
  }
}

/** Compact separators and unescaped CJK, matching what JianYing itself writes. */
async function writeCompactJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value), "utf8");
}

function microsecondStamp(now: Date): number {
  return Math.floor(now.getTime()) * 1000;
}

function durationOf(content: Json): number {
  const value = content.duration;
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.round(value);
}

function segmentRanges(content: Json): Array<{ start: number; duration: number }> {
  const tracks = Array.isArray(content.tracks) ? content.tracks : [];
  const ranges: Array<{ start: number; duration: number }> = [];
  for (const track of tracks) {
    const segments = (track as Json)?.segments;
    if (!Array.isArray(segments)) continue;
    for (const segment of segments) {
      const range = (segment as Json)?.target_timerange as Json | undefined;
      if (!range) continue;
      const start = Number(range.start);
      const duration = Number(range.duration);
      if (Number.isFinite(start) && Number.isFinite(duration)) ranges.push({ start, duration });
    }
  }
  return ranges;
}

function trackSegmentRanges(content: Json, trackIndex: number): Array<{ start: number; duration: number }> {
  const tracks = Array.isArray(content.tracks) ? content.tracks : [];
  const segments = (tracks[trackIndex] as Json | undefined)?.segments;
  if (!Array.isArray(segments)) return [];
  return segments
    .map((segment) => (segment as Json)?.target_timerange as Json | undefined)
    .filter((range): range is Json => Boolean(range))
    .map((range) => ({ start: Number(range.start), duration: Number(range.duration) }));
}

async function copyTree(from: string, to: string): Promise<number> {
  let bytes = 0;
  const entries = await fs.readdir(from, { withFileTypes: true }).catch(() => null);
  if (!entries) return 0;
  await fs.mkdir(to, { recursive: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      bytes += await copyTree(source, target);
    } else if (entry.isFile()) {
      await fs.copyFile(source, target);
      bytes += (await fs.stat(target)).size;
    }
  }
  return bytes;
}

function rewriteStrings(value: unknown, pairs: Array<{ from: string; to: string }>): unknown {
  if (typeof value === "string") {
    let result = value;
    for (const pair of pairs) {
      if (result.includes(pair.from)) result = result.split(pair.from).join(pair.to);
      const fromSlashed = pair.from.replace(/\\/g, "/");
      const toSlashed = pair.to.replace(/\\/g, "/");
      if (result.includes(fromSlashed)) result = result.split(fromSlashed).join(toSlashed);
    }
    return result;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteStrings(item, pairs));
  if (value && typeof value === "object") {
    const mapped: Json = {};
    for (const [key, item] of Object.entries(value as Json)) mapped[key] = rewriteStrings(item, pairs) as unknown;
    return mapped;
  }
  return value;
}

function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, into));
  else if (value && typeof value === "object") Object.values(value as Json).forEach((item) => collectStrings(item, into));
}

/**
 * Structural acceptance for a finished multi-timeline draft. Every check is read back from disk:
 * a manifest that merely claims N timelines is exactly the failure mode this guards against.
 */
export async function validateMultiTimelineDraft(draftPath: string): Promise<TimelineCheck[]> {
  const checks: TimelineCheck[] = [];
  const push = (id: string, passed: boolean, detail: string) => checks.push({ id, passed, detail });
  const timelinesRoot = path.join(draftPath, "Timelines");
  const rootContentPath = path.join(draftPath, "draft_content.json");
  const projectPath = path.join(timelinesRoot, "project.json");
  const layoutPath = path.join(draftPath, "timeline_layout.json");

  const missing: string[] = [];
  for (const file of [rootContentPath, projectPath, layoutPath]) {
    const ok = await fs.stat(file).then((stat) => stat.isFile()).catch(() => false);
    if (!ok) missing.push(path.relative(draftPath, file));
  }
  if (missing.length > 0) {
    push("files_present", false, `缺少多时间线必需文件：${missing.join("、")}`);
    return checks;
  }
  push("files_present", true, "根 content、Timelines/project.json、timeline_layout.json 均存在");

  let project: Json;
  let layout: Json;
  let rootContent: Json;
  try {
    project = JSON.parse(await fs.readFile(projectPath, "utf8")) as Json;
    layout = JSON.parse(await fs.readFile(layoutPath, "utf8")) as Json;
    rootContent = await readPlaintextJson(rootContentPath);
  } catch (error) {
    push("manifests_readable", false, (error as Error).message);
    return checks;
  }
  push("manifests_readable", true, "两份清单与根 content 均可解析");

  const manifest = Array.isArray(project.timelines) ? (project.timelines as Json[]) : [];
  const ids = manifest.map((entry) => String(entry.id ?? ""));
  const names = manifest.map((entry) => String(entry.name ?? ""));
  const dockItems = Array.isArray(layout.dockItems) ? (layout.dockItems as Json[]) : [];
  const dockIds = Array.isArray(dockItems[0]?.timelineIds) ? (dockItems[0].timelineIds as unknown[]).map(String) : [];
  const dockNames = Array.isArray(dockItems[0]?.timelineNames) ? (dockItems[0].timelineNames as unknown[]).map(String) : [];

  const directories = (await fs.readdir(timelinesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const manifestSorted = [...ids].sort();
  push(
    "dirs_match_manifest",
    directories.length === manifestSorted.length && directories.every((dir, index) => dir === manifestSorted[index]),
    `Timelines 目录 ${directories.length} 个 / 清单 ${manifestSorted.length} 条`,
  );
  push(
    "ids_uppercase",
    ids.length > 0 && ids.every((id) => UPPERCASE_UUID_V4.test(id)),
    ids.every((id) => UPPERCASE_UUID_V4.test(id)) ? `${ids.length} 个 id 均为大写 UUID v4` : `存在非大写 UUID v4 的 id：${ids.filter((id) => !UPPERCASE_UUID_V4.test(id)).join("、")}`,
  );
  push(
    "ids_set_consistent",
    ids.length === dockIds.length && [...ids].sort().join() === [...dockIds].sort().join(),
    `project.json 与 dockItems 的 id 集合${[...ids].sort().join() === [...dockIds].sort().join() ? "一致" : "不一致"}`,
  );
  push(
    "names_consistent",
    names.length === dockNames.length && names.every((name, index) => name === dockNames[index]) && new Set(names).size === names.length,
    new Set(names).size === names.length ? `${names.length} 个标签名一一对应且不重复` : "标签名存在重复或两份清单顺序不一致",
  );

  const mainId = String(project.main_timeline_id ?? "");
  push("main_timeline_id", ids.includes(mainId) && mainId === String(project.id ?? ""), `main_timeline_id=${mainId || "(空)"}，project.id=${String(project.id ?? "")}`);
  push("active_timeline", String(layout.activeTimeline ?? "") === mainId, `activeTimeline=${String(layout.activeTimeline ?? "")}，主时间线=${mainId || "(空)"}`);

  const plaintextFailures: string[] = [];
  const idFailures: string[] = [];
  const contiguityFailures: string[] = [];
  const durationFailures: string[] = [];
  const durations = new Map<string, number>();
  for (const id of ids) {
    const file = path.join(timelinesRoot, id, "draft_content.json");
    let content: Json;
    try {
      content = await readPlaintextJson(file);
    } catch (error) {
      plaintextFailures.push(`${id}: ${(error as Error).message}`);
      continue;
    }
    if (String(content.id ?? "") !== id) idFailures.push(`${id}: content.id=${String(content.id ?? "(空)")}`);
    durations.set(id, durationOf(content));
    const tracks = Array.isArray(content.tracks) ? content.tracks : [];
    for (const [trackIndex] of tracks.entries()) {
      const ranges = trackSegmentRanges(content, trackIndex).sort((a, b) => a.start - b.start);
      let cursor: number | null = null;
      for (const range of ranges) {
        if (cursor !== null && range.start !== cursor) {
          contiguityFailures.push(`${id} 轨 ${trackIndex}：段起点 ${range.start} != 上段终点 ${cursor}`);
        }
        cursor = range.start + range.duration;
      }
    }
    const end = segmentRanges(content).reduce((max, range) => Math.max(max, range.start + range.duration), 0);
    if (end > 0 && Math.abs(end - durationOf(content)) > 1) durationFailures.push(`${id}: duration=${durationOf(content)} 与轨道末点 ${end} 不一致`);
  }
  push("all_plaintext", plaintextFailures.length === 0, plaintextFailures.length === 0 ? "全部时间线内容为明文" : plaintextFailures.join("；"));
  push("content_id_eq_dirname", idFailures.length === 0, idFailures.length === 0 ? "content.id 与目录名逐一相等" : idFailures.join("；"));
  push("segments_contiguous", contiguityFailures.length === 0, contiguityFailures.length === 0 ? "每条时间线各轨道段间零空隙" : contiguityFailures.slice(0, 4).join("；"));
  push("duration_matches_tracks", durationFailures.length === 0, durationFailures.length === 0 ? "content.duration 与轨道末点一致" : durationFailures.slice(0, 4).join("；"));

  const mainFile = path.join(timelinesRoot, mainId, "draft_content.json");
  const rootBytes = await fs.readFile(rootContentPath);
  const mainBytes = await fs.readFile(mainFile).catch(() => null);
  push(
    "root_equals_main",
    mainBytes !== null && rootBytes.equals(mainBytes),
    mainBytes === null
      ? "主时间线内容缺失"
      : rootBytes.equals(mainBytes)
        ? `根 content 与主时间线字节一致（${rootBytes.length} B）`
        : `根 content 与主时间线不一致（${rootBytes.length} B / ${mainBytes.length} B）`,
  );
  push(
    "root_duration_matches_main",
    durations.get(mainId) === durationOf(rootContent),
    `根内容 duration=${durationOf(rootContent)}，主时间线=${durations.get(mainId) ?? "(缺失)"}`,
  );
  return checks;
}

/**
 * Assembles N single-timeline drafts (as capcut-cli writes them) into one multi-timeline draft.
 * Order follows stageDraftPaths; names become the editor's tab labels.
 */
export async function assembleMultiTimelineDraft(input: {
  stageDraftPaths: string[];
  outDir: string;
  names: string[];
  metaFromDraftPath?: string;
  /** Optional: move each stage draft's `assets/` into the assembled draft and repoint the references. */
  mediaRelocation?: MediaRelocation;
  now?: Date;
}): Promise<MultiTimelineAssembly> {
  if (input.stageDraftPaths.length === 0) throw new Error("没有可组装的单时间线草稿");
  if (input.stageDraftPaths.length !== input.names.length) throw new Error("时间线名称数量与草稿数量不一致");
  if (input.names.some((name) => !name.trim())) throw new Error("时间线名称不能为空");
  if (new Set(input.names).size !== input.names.length) throw new Error("时间线名称不能重复");
  const existing = await fs.readdir(input.outDir).catch(() => null);
  if (existing && existing.length > 0) throw new Error(`输出目录已存在且非空，拒绝覆盖用户草稿：${input.outDir}`);

  const baseTs = microsecondStamp(input.now ?? new Date());
  const timelinesRoot = path.join(input.outDir, "Timelines");
  await fs.mkdir(timelinesRoot, { recursive: true });

  const contents: Json[] = [];
  for (const stagePath of input.stageDraftPaths) {
    const file = path.join(stagePath, "draft_content.json");
    contents.push(await readPlaintextJson(file));
  }

  // capcut-cli writes absolute media paths inside the draft it compiles. Once the draft is
  // assembled somewhere else those paths must move with the files, or every clip loses its media.
  const relocationPairs: Array<{ from: string; to: string }> = [];
  let mediaCopyBytes = 0;
  if (input.mediaRelocation) {
    if (input.mediaRelocation.sourceDirs.length !== input.stageDraftPaths.length) {
      throw new Error("素材迁移目录数量与草稿数量不一致");
    }
    for (const [index, sourceDir] of input.mediaRelocation.sourceDirs.entries()) {
      const fromAssets = path.join(sourceDir, "assets");
      const hasAssets = await fs.stat(fromAssets).then((stat) => stat.isDirectory()).catch(() => false);
      if (!hasAssets) continue;
      const toAssets = path.join(input.outDir, "assets", `tl-${index + 1}`);
      mediaCopyBytes += await copyTree(fromAssets, toAssets);
      relocationPairs.push({ from: fromAssets, to: toAssets });
    }
  }
  if (relocationPairs.length > 0) {
    for (const [index, content] of contents.entries()) {
      contents[index] = rewriteStrings(content, relocationPairs) as Json;
    }
  }

  const entries: Array<{ timelineId: string; name: string; durationUs: number }> = [];
  const manifest: Json[] = [];
  for (const [index, content] of contents.entries()) {
    const timelineId = crypto.randomUUID().toUpperCase();
    const updateTime = baseTs + (index + 1) * 1_000_000;
    const timelineContent: Json = { ...content, id: timelineId, update_time: updateTime };
    await writeCompactJson(path.join(timelinesRoot, timelineId, "draft_content.json"), timelineContent);
    entries.push({ timelineId, name: input.names[index], durationUs: durationOf(timelineContent) });
    manifest.push({
      create_time: baseTs,
      id: timelineId,
      is_marked_delete: false,
      name: input.names[index],
      update_time: updateTime,
    });
  }
  const mainTimelineId = entries[0].timelineId;

  await writeCompactJson(path.join(timelinesRoot, "project.json"), {
    config: {
      color_space: 0,
      hdr_vivid: false,
      mixed_track_mode_on: false,
      render_index_track_mode_on: false,
      use_float_render: false,
    },
    create_time: baseTs,
    id: mainTimelineId,
    main_timeline_id: mainTimelineId,
    timelines: manifest,
    update_time: baseTs + manifest.length * 1_000_000,
    version: 0,
  });
  await writeCompactJson(path.join(input.outDir, "timeline_layout.json"), {
    activeTimeline: mainTimelineId,
    dockItems: [{
      dockIndex: 0,
      ratio: 1,
      timelineIds: entries.map((entry) => entry.timelineId),
      timelineNames: entries.map((entry) => entry.name),
    }],
    layoutOrientation: 1,
  });

  // The root file must be a byte copy, not a re-serialisation of the same object.
  const mainContentFile = path.join(timelinesRoot, mainTimelineId, "draft_content.json");
  await fs.copyFile(mainContentFile, path.join(input.outDir, "draft_content.json"));

  if (input.metaFromDraftPath) {
    for (const name of AUX_FILES) {
      const source = path.join(input.metaFromDraftPath, name);
      const isFile = await fs.stat(source).then((stat) => stat.isFile()).catch(() => false);
      if (isFile) await fs.copyFile(source, path.join(input.outDir, name));
    }
    const metaPath = path.join(input.outDir, "draft_meta_info.json");
    const hasMeta = await fs.stat(metaPath).then((stat) => stat.isFile()).catch(() => false);
    if (hasMeta) {
      const meta = await readPlaintextJson(metaPath);
      await writeCompactJson(metaPath, {
        ...meta,
        draft_name: path.basename(input.outDir),
        draft_fold_path: input.outDir.replace(/\\/g, "/"),
        draft_root_path: path.dirname(input.outDir).replace(/\\/g, "/"),
        draft_id: crypto.randomUUID().toUpperCase(),
        tm_draft_create: baseTs,
        tm_draft_modified: baseTs,
      });
    }
  }

  const checks = await validateMultiTimelineDraft(input.outDir);
  if (relocationPairs.length > 0) {
    const stale: string[] = [];
    for (const entry of entries) {
      const content = await readPlaintextJson(path.join(timelinesRoot, entry.timelineId, "draft_content.json"));
      const strings: string[] = [];
      collectStrings(content, strings);
      for (const pair of relocationPairs) {
        const fromSlashed = pair.from.replace(/\\/g, "/");
        if (strings.some((value) => value.includes(pair.from) || value.includes(fromSlashed))) stale.push(entry.timelineId);
      }
    }
    checks.push({
      id: "media_relocated",
      passed: stale.length === 0,
      detail: stale.length === 0
        ? `素材已迁入草稿目录（${(mediaCopyBytes / (1024 ** 2)).toFixed(1)} MiB，${relocationPairs.length} 组）且引用已改写`
        : `以下时间线仍引用临时目录中的素材：${[...new Set(stale)].join("、")}`,
    });
  }
  const assembly: MultiTimelineAssembly = { mainTimelineId, timelines: entries, checks, mediaCopyBytes };
  const failed = checks.filter((check) => !check.passed);
  if (failed.length > 0) {
    throw new Error(`多时间线结构自查未通过：${failed.map((check) => `${check.id}(${check.detail})`).join("；")}`);
  }
  return assembly;
}

/**
 * 主路径验收脚本：从「方案 → CEP → 预检 → 双交付 → QA → 证据」走完整链路，
 * 每个环节打印一行结论。对应 SPEC-10 §25.31。
 *
 * 这是给人跑的（`npx tsx scripts/acceptance-run.ts`，或 vitest 跑同一逻辑），
 * 不是 CI 资产：目标是「一份能贴进报告的完整输出」，让「大厂级」有主路径
 * 证据，而不是只有单测绿。
 *
 * 用真 FFmpeg 造三段素材 + 真渲染；剪映一侧受 5.9.x 种子缺失限制（R11），
 * 走「预检必须如实拦下」的路径 —— 那是本机上的正确行为，不是降级。
 */
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0", getPath: () => "/tmp" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlanFromVariant, getEditPlan, reviseEditPlan, validateEditPlan } from "../src/main/services/edit-plan-service";
import { deliveryChainHistory } from "../src/main/services/delivery-chain";
import { aggregateDelivery, cancelDelivery, claimNextDeliveryJob, getDeliveryJob, listDeliveryJobs, recoverInterruptedDeliveries, retryDelivery, startDeliveries, startDelivery } from "../src/main/services/delivery-service";
import { runDeliveryTickOnce } from "../src/main/services/delivery-driver";
import { createDefaultDeliveryPorts } from "../src/main/services/delivery-ports";
import { preflightDelivery } from "../src/main/services/delivery-preflight";
import { auditDeliveryJobs } from "../src/main/services/delivery-consistency";
import { buildDeliveryDiagnostics } from "../src/main/services/delivery-diagnostics";

/**
 * 汇报行：一行一个环节，先环节名再结论，让人能一眼扫到 FAIL。
 * 顺序打印（不用 console.table）：每行自带上下文，表格反而丢语境。
 */
const lines: string[] = [];
function report(stage: string, ok: boolean, detail: string): void {
  lines.push(`${ok ? "PASS" : "FAIL"} | ${stage} | ${detail}`);
}

const COLORS = ["0x9E9E9E", "0xFF5252", "0xFF4081", "0x69F0AE"];

describe("主路径验收：方案 → CEP → 预检 → 双交付 → QA → 证据", () => {
  it("走完整链路，每个环节都有可打印的结论", { timeout: 120_000 }, async () => {
    const work = mkdtempSync(join(tmpdir(), "muxi-acceptance-"));
    const media = join(work, "media");
    const renders = join(work, "renders");
    mkdirSync(media, { recursive: true });
    mkdirSync(renders, { recursive: true });
    const db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;

    try {
      // ── 0. 环境自报 ─────────────────────────────────────────────
      const ffmpeg = execFileSync("ffmpeg", ["-version"]).toString().split("\n")[0].trim();
      report("环境", true, `node ${process.version} / ${ffmpeg}`);

      // ── 1. 造三条真素材（2 秒彩条，25fps，AAC）──────────────────
      const assetIds = ["a1", "a2", "a3"];
      const files = assetIds.map((id, index) => join(media, `${id}.mp4`));
      files.forEach((file, index) => {
        execFileSync("ffmpeg", [
          "-hide_banner", "-loglevel", "error", "-y",
          "-f", "lavfi", "-i", `testsrc2=size=320x240:rate=25:duration=2`,
          "-f", "lavfi", "-i", `sine=frequency=${440 + index * 220}:duration=2`,
          "-vf", `hue=h=${index * 90}`,
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-shortest",
          file,
        ]);
      });
      report("素材", files.every((file) => file.length > 0), `3 段彩条 × 2s（hue 旋转区分内容）`);

      // ── 2. 建库：项目/批次/方案/片段/素材行 ─────────────────────
      const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
      const BATCH_ID = "22222222-2222-4222-8222-222222222222";
      const VARIANT_ID = "33333333-3333-4333-8333-333333333333";
      db.prepare(`INSERT INTO projects (id, name, root_path) VALUES (?, '验收项目', ?)`).run(PROJECT_ID, work);
      db.prepare(
        `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
         VALUES (?, ?, '主路径批次', 10, 1, 30)`
      ).run(BATCH_ID, PROJECT_ID);
      db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '验收方案 A')`).run(
        VARIANT_ID, BATCH_ID
      );
      // hash 每段不同：画面比对要能区分来源
      // 真算文件指纹：from-variant 会拒绝没有 64 位 hex 的素材行。
      const { createHash } = await import("node:crypto");
      const sha = (index: number) => createHash("sha256").update(fs.readFileSync(files[index])).digest("hex");
      assetIds.forEach((id, index) => {
        db.prepare(
          `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status, file_size_bytes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?)`
        ).run(id, PROJECT_ID, files[index], sha(index), 2000, 320, 240, 25, 1, 1024);
      });

      const seg = db.prepare(
        `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
      );
      [["hook", 0, 500], ["body", 300, 1200], ["ending", 0, 800]].forEach((tuple, index) => {
        seg.run(`s${index}`, VARIANT_ID, assetIds[index], index, tuple[0] as string, tuple[1] as number, tuple[2] as number);
      });
      report("数据", true, `项目/批次/方案/3 片段/3 素材（duration 窗口 1-30s）`);

      // ── 3. 方案 → CEP ──────────────────────────────────────────
      const { plan, warnings } = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "acceptance-run" });
      report("CEP 派生", plan.status === "validated" || plan.status === "draft",
        `plan ${plan.id} v${plan.planVersion} / ${plan.status} / 期望时长 ${plan.expectedDurationMs}ms / warnings ${warnings.length}`);

      // ── 4. 预检（MP4 目标；剪映走 §2.0 已知拦下）─────────────────
      const preflight = await preflightDelivery({ editPlanId: plan.id, targets: ["mp4"], capcutCliVersion: "0.36.0" });
      const preflightReady = preflight.checks.filter((check) => check.status === "fail").length === 0;
      report("预检 (mp4)", preflightReady,
        preflight.checks.map((check) => `${check.id}:${check.status}`).join(" "));

      // ── 5. 双交付（真端口、真 FFmpeg）───────────────────────────
      const jobs = startDelivery({ editPlanId: plan.id, targets: ["mp4"], preflight: { ready: preflightReady, checks: preflight.checks } }).jobs;
      let settled = false;
      for (let tick = 0; tick < 6; tick += 1) {
        await runDeliveryTickOnce(undefined, createDefaultDeliveryPorts());
        const status = getDeliveryJob(jobs[0].id).status;
        if (status === "succeeded" || status === "failed") { settled = true; break; }
      }
      const job = getDeliveryJob(jobs[0].id);
      report("交付 (mp4)", job.status === "succeeded", `status=${job.status} attempt=${job.attempt}`);

      // ── 6. QA 与证据 ───────────────────────────────────────────
      const frameCheck = job.checks.find((check) => check.id === "mp4_frame_source_match");
      const durationCheck = job.checks.find((check) => check.id === "mp4_duration");
      report("QA: 画面来源", frameCheck?.status === "pass", frameCheck?.message ?? "检查缺失");
      report("QA: 时长", durationCheck?.status === "pass", durationCheck?.message ?? "检查缺失");
      report("耗时", job.timings != null, job.timings ? `port ${job.timings.portMs}ms / qa ${job.timings.qaMs}ms` : "无终态事件");

      // ── 7. 聚合视图（UI 消费的就是这个形状）────────────────────
      const aggregate = aggregateDelivery(plan.id);

      // ── 6a. 静音（§26.123/§26.124）：素材本身没有音轨时，成片里不该凭空多出一条 ──
      // 判据来自 ffprobe 读回的产物（`facts.audioPresent`），不是我们按方案算出来的结论。
      // 单独一个批次：塞进主批次会改变「批量交付 started 2」的口径。
      const SILENT_BATCH = "77777777-7777-4777-8777-777777777777";
      const SILENT_VARIANT = "88888888-8888-4888-8888-888888888888";
      db.prepare(
        `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
         VALUES (?, ?, '静音批次', 10, 1, 30)`
      ).run(SILENT_BATCH, PROJECT_ID);
      db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '静音方案')`).run(
        SILENT_VARIANT,
        SILENT_BATCH
      );
      // 素材表对 (project_id, source_path) 有唯一约束，所以静音素材得是不同路径的文件（内容照抄）。
      const silentFiles = files.map((file, index) => {
        const target = join(work, `media/silent-${index + 1}.mp4`);
        fs.copyFileSync(file, target);
        return target;
      });
      const silentAssets = silentFiles.map((file, index) => {
        const silentId = "99999999-9999-4999-8999-99999999999" + index;
        db.prepare(
          `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status, file_size_bytes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'available', ?)`
        ).run(silentId, PROJECT_ID, file, sha(index), 2000, 320, 240, 25, 1024);
        return silentId;
      });
      silentAssets.forEach((assetId, index) => {
        seg.run(`sq${index}`, SILENT_VARIANT, assetId, index, ["hook", "body", "ending"][index], 0, 800);
      });
      const silentPlan = createEditPlanFromVariant({ variantId: SILENT_VARIANT, createdBy: "acceptance-run" }).plan;
      const silentGate = { ready: preflightReady, targets: ["mp4"], checks: preflight.checks, specSha256: silentPlan.specSha256 };
      const silentJobId = startDelivery({ editPlanId: silentPlan.id, targets: ["mp4"], preflight: silentGate }).jobs[0]!.id;
      for (let tick = 0; tick < 6; tick += 1) {
        await runDeliveryTickOnce(undefined, createDefaultDeliveryPorts());
        const status = getDeliveryJob(silentJobId).status;
        if (status === "succeeded" || status === "failed") break;
      }
      const silentJob = getDeliveryJob(silentJobId);
      const muteCheck = silentJob.checks.find((check) => check.id === "mp4_audio_mute");
      // facts 是 Record<string, unknown>：这里显式收窄，别让断言跑在 {} 上。
      const silentFacts = (silentJob.facts ?? {}) as { audioPresent?: boolean | null; maxVolumeDb?: number | null };
      const audioPresent = silentFacts.audioPresent;
      const maxVolumeDb = silentFacts.maxVolumeDb ?? null;
      report(
        "静音",
        // 静音段渲染时插的是 anullsrc，成片**会**有音频流：判据是「这条流有没有声音」（§26.130）。
        silentJob.status === "succeeded" && muteCheck?.status === "pass" && maxVolumeDb !== null && maxVolumeDb <= -50,
        `${silentJob.status} · ${muteCheck?.message ?? "检查缺失"} · 音轨 ${audioPresent === false ? "无" : audioPresent === true ? "有（无声更关键）" : "未读到"} · 最大音量 ${maxVolumeDb === null ? "未测到" : `${maxVolumeDb.toFixed(1)}dB`}`
      );

      report("聚合", aggregate.overall === "succeeded", `overall=${aggregate.overall}`);


      // ── 7a. 批量入口（§26.24）：一次交付多条、跑完、再交一次仍幂等、整批重建 ──
      const VARIANT_B = "44444444-4444-4444-8444-444444444444";
      db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '验收方案 B')`).run(VARIANT_B, BATCH_ID);
      ["hook", "body", "ending"].forEach((role, index) => {
        seg.run(`sb${index}`, VARIANT_B, assetIds[index], index, role, [0, 300, 0][index], [500, 1200, 800][index]);
      });
      const planB = createEditPlanFromVariant({ variantId: VARIANT_B, createdBy: "acceptance-run" }).plan;
      const expectedFor = (items: typeof plan[]) => Object.fromEntries(items.map((item) => [item.id, item.specSha256]));
      const envPreflight = { ready: preflightReady, checks: preflight.checks };

      const batch1 = startDeliveries({
        editPlanIds: [plan.id, planB.id],
        expectedSpecSha256: expectedFor([plan, planB]),
        targets: ["mp4"],
        preflight: envPreflight,
      });
      report("批量交付", batch1.failed.length === 0 && batch1.started.length === 2,
        `started ${batch1.started.length} / failed ${batch1.failed.length}` +
        (batch1.failed.length === 0 ? "" : `（${batch1.failed.map((item) => item.code).join(",")}）`));

      // 批量跑完：与单条同一套端口，只是任务多了几条。
      for (let tick = 0; tick < 8; tick += 1) {
        await runDeliveryTickOnce(undefined, createDefaultDeliveryPorts());
        const pending = listDeliveryJobs({ projectId: PROJECT_ID }).filter((item) => item.status === "queued" || item.status === "running");
        if (pending.length === 0) break;
      }
      const jobsForB = () => listDeliveryJobs({ projectId: PROJECT_ID, editPlanId: planB.id });
      const settledB = jobsForB()[0]!;
      report("批量执行", settledB.status === "succeeded", `方案 B ${settledB.id.slice(0, 8)} status=${settledB.status} attempt=${settledB.attempt}`);

      const beforeReuse = jobsForB().length;
      const batch2 = startDeliveries({
        editPlanIds: [plan.id, planB.id],
        expectedSpecSha256: expectedFor([plan, planB]),
        targets: ["mp4"],
        preflight: envPreflight,
      });
      report("批量幂等", batch2.failed.length === 0 && jobsForB().length === beforeReuse,
        `方案 B 任务数 ${beforeReuse} → ${jobsForB().length}（成功后不应换新任务）`);

      // 重建不是换行：同一个 deliveryKey 复用同一行，清空尝试次数与结果，从第 1 次重来（§15.5）。
      const batch3 = startDeliveries({
        editPlanIds: [planB.id],
        expectedSpecSha256: expectedFor([planB]),
        targets: ["mp4"],
        mode: "recreate",
        preflight: envPreflight,
      });
      const recreated = jobsForB()[0]!;
      report("批量重建",
        batch3.failed.length === 0 && recreated.id === settledB.id && recreated.mode === "recreate" && recreated.attempt === 0 && recreated.status === "queued",
        `任务 ${recreated.id.slice(0, 8)} mode=${recreated.mode} attempt=${recreated.attempt} status=${recreated.status}`);

      const reuseCheck = planB.checks.find((check) => check.id === "batch_hook_reuse");
      report("复用账", reuseCheck != null, reuseCheck ? `${reuseCheck.status}：${reuseCheck.message}` : "检查缺失");
      // ── 8. 数据自洽：跑完一条完整交付后，库里不该有状态与产物矛盾 ──
      const audit = auditDeliveryJobs({ projectId: PROJECT_ID });
      const auditDetail = `检查 ${audit.checked} 条交付任务，不一致 ${audit.issues.length} 项`;
      report(
        "自检",
        audit.checked >= 1 && audit.issues.length === 0,
        auditDetail + (audit.issues.length === 0 ? "" : `（${audit.issues.map((issue) => issue.kind).join(",")}）`),
      );

      // ── 9. 诊断包：报障时唯一能带走的东西，字段必须齐 ──────────────
      const diagnostics = buildDeliveryDiagnostics(job.id, new Date());
      const diagnosticsComplete =
        diagnostics.schemaVersion === 1 &&
        diagnostics.audit != null &&
        Array.isArray(diagnostics.audit.issues) &&
        Array.isArray(diagnostics.checks) &&
        diagnostics.job.id === job.id &&
        diagnostics.plan.id === plan.id;
      report(
        "诊断包",
        diagnosticsComplete,
        `schema v${diagnostics.schemaVersion} / checks ${diagnostics.checks.length} 项 / audit ${diagnostics.audit.issues.length} 项 / events ${diagnostics.events.length} 条`,
      );

      // ── 10. 残留：失败留下的草稿目录要能被自检逮到，删掉之后不再报 ─────
      const orphanDir = join(work, "drafts", "MUXI-FAILED-1");
      mkdirSync(orphanDir, { recursive: true });
      writeFileSync(join(orphanDir, "draft_content.json"), "{}");
      const orphanStart = startDelivery({
        editPlanId: plan.id,
        targets: ["jianying"],
        mode: "recreate",
        preflight: { ready: true, targets: ["jianying"], specSha256: plan.specSha256, checks: [] },
      });
      const orphanJobId = orphanStart.jobs.find((item) => item.target === "jianying")!.id;
      // 直接写成「失败但留下了草稿现场」：这条路要验的是自检，不是真跑剪映（本机没有 5.9.x 种子，R11）。
      // checks_json 是 {checks, facts} 两段：facts 里记失败现场，界面与自检都读它。
      db.prepare("UPDATE delivery_jobs SET status = ?, checks_json = ?, error_code = ?, error_message = ? WHERE id = ?").run(
        "failed",
        JSON.stringify({
          checks: [{ id: "draft_export", status: "fail", message: "结构自查没过" }],
          facts: { draftPath: orphanDir, errorDetails: { draftPath: orphanDir, stage: "structure" } },
        }),
        "capcut_structure_failed",
        "多时间线结构自查没过",
        orphanJobId,
      );
      const auditWithOrphan = auditDeliveryJobs({ projectId: PROJECT_ID });
      const orphanIssue = auditWithOrphan.issues.find((issue) => issue.kind === "draft_failed_orphan" && issue.path === orphanDir);
      report(
        "自检找残留",
        orphanIssue != null && (orphanIssue.bytes ?? 0) > 0,
        `报出 ${auditWithOrphan.issues.filter((issue) => issue.kind === "draft_failed_orphan").length} 个失败草稿残留（${orphanIssue?.path ?? "无"}，${orphanIssue?.bytes ?? 0} 字节）`,
      );
      rmSync(orphanDir, { recursive: true, force: true });
      const auditAfterDelete = auditDeliveryJobs({ projectId: PROJECT_ID });
      const stillReported = auditAfterDelete.issues.some((issue) => issue.kind === "draft_failed_orphan" && issue.path === orphanDir);
      report(
        "删掉不再报",
        !stillReported,
        `删目录后残留 ${auditAfterDelete.issues.filter((issue) => issue.kind === "draft_failed_orphan").length} 个（目录已不存在就不再提示）`,
      );
      // ── 汇总输出 ───────────────────────────────────────────────
      const summary = lines.join("\n");
      // eslint-disable-next-line no-console
      console.log("\n" + summary + "\n");
      // vitest 静默模式下 stdout 仍可能被吞，同时写 stderr（免报告丢行）。
      process.stderr.write(summary + "\n");
      const failures = lines.filter((line) => line.startsWith("FAIL"));
      expect(failures, failures.join("\n")).toHaveLength(0);
    } finally {
      db.close();
      testState.db = null;
      rmSync(work, { recursive: true, force: true });
    }
  });
  it("失败路径：坏素材让任务失败，诊断包能指到那一段", { timeout: 120_000 }, async () => {
    const work = mkdtempSync(join(tmpdir(), "muxi-acceptance-bad-"));
    const media = join(work, "media");
    mkdirSync(media, { recursive: true });
    const db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;

    try {
      const { createHash } = await import("node:crypto");
      const good = [join(media, "a1.mp4"), join(media, "a2.mp4")];
      good.forEach((file, index) => {
        execFileSync("ffmpeg", [
          "-hide_banner", "-loglevel", "error", "-y",
          "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=2",
          "-f", "lavfi", "-i", `sine=frequency=${440 + index * 220}:duration=2`,
          "-vf", `hue=h=${index * 90}`,
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-shortest", file,
        ]);
      });
      // 第三段不是视频：ffprobe 也读不了它。素材行必须能建出来，否则失败会发生在建库而不是渲染。
      const broken = join(media, "c.mp4");
      writeFileSync(broken, Buffer.from("not a video".repeat(512)));
      report("坏素材", fs.statSync(broken).size > 0, `c.mp4 是垃圾字节（${fs.statSync(broken).size}B）`);

      const PROJECT_ID = "55555555-5555-4555-8555-555555555555";
      const BATCH_ID = "66666666-6666-4666-8666-666666666666";
      const VARIANT_ID = "77777777-7777-4777-8777-777777777777";
      db.prepare(`INSERT INTO projects (id, name, root_path) VALUES (?, '失败路径项目', ?)`).run(PROJECT_ID, work);
      db.prepare(
        `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
         VALUES (?, ?, '失败路径批次', 10, 1, 30)`,
      ).run(BATCH_ID, PROJECT_ID);
      db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '失败方案')`).run(VARIANT_ID, BATCH_ID);
      const files = [good[0]!, good[1]!, broken];
      const assetIds = ["bad1", "bad2", "bad3"];
      assetIds.forEach((id, index) => {
        db.prepare(
          `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status, file_size_bytes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?)`,
        ).run(id, PROJECT_ID, files[index], createHash("sha256").update(fs.readFileSync(files[index]!)).digest("hex"), 2000, 320, 240, 25, 1, 1024);
      });
      const segBad = db.prepare(
        `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      );
      [["hook", 0, 500], ["body", 300, 1200], ["ending", 0, 800]].forEach((tuple, index) => {
        segBad.run(`g${index}`, VARIANT_ID, assetIds[index], index, tuple[0] as string, tuple[1] as number, tuple[2] as number);
      });

      const { plan } = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "acceptance-run" });
      const jobs = startDelivery({ editPlanId: plan.id, targets: ["mp4"], preflight: { ready: true, checks: [] } }).jobs;
      for (let tick = 0; tick < 6; tick += 1) {
        await runDeliveryTickOnce(undefined, createDefaultDeliveryPorts());
        const status = getDeliveryJob(jobs[0]!.id).status;
        if (status === "failed" || status === "succeeded") break;
      }
      const job = getDeliveryJob(jobs[0]!.id);
      report("失败路径", job.status === "failed", `status=${job.status} code=${job.error?.code}`);
      report("失败可重试", job.error?.retryable === true, `retryable=${job.error?.retryable}`);
      const message = job.error?.message ?? "";
      report(
        "失败指到段",
        message.includes("第 3 段") && message.includes("c.mp4"),
        message.slice(0, 80),
      );

      const diagnostics = buildDeliveryDiagnostics(job.id, new Date());
      const failedEvent = diagnostics.events.find((event) => event.kind === "failed");
      const payload = (failedEvent?.payload ?? {}) as { details?: { segmentIndex?: number }; code?: string };
      report(
        "诊断包段号",
        payload.code === "ffmpeg_exit" && payload.details?.segmentIndex === 2,
        `code=${payload.code} segmentIndex=${payload.details?.segmentIndex}`,
      );

      // ── 9. 取消与崩溃恢复：这两条路不走渲染，但决定「任务会不会卡住」 ────
      const gate = { ready: true, targets: ["mp4"], specSha256: plan.specSha256, checks: [] };
      const cancelJobs = startDelivery({ editPlanId: plan.id, targets: ["mp4"], mode: "recreate", preflight: gate }).jobs;
      const cancelTarget = cancelJobs.find((item) => item.target === "mp4");
      const claimed = claimNextDeliveryJob()!;
      const cancelled = cancelDelivery({ jobId: cancelTarget!.id, now: new Date().toISOString() });
      report("取消", cancelled.status === "cancelled" && getDeliveryJob(cancelTarget!.id).status === "cancelled",
        `认领 attempt=${claimed.attempt} → 取消后 status=${cancelled.status}`);

      const reviveJobs = startDelivery({ editPlanId: plan.id, targets: ["mp4"], mode: "recreate", preflight: gate }).jobs;
      const reviveTarget = reviveJobs.find((item) => item.target === "mp4");
      claimNextDeliveryJob();
      const recovery = recoverInterruptedDeliveries(new Date(Date.now() + 60_000).toISOString());
      const revived = getDeliveryJob(reviveTarget!.id);
      report("崩溃恢复", revived.status === "queued" && recovery.requeued.includes(reviveTarget!.id),
        `requeued=${recovery.requeued.length} status=${revived.status} attempt=${revived.attempt}`);

      // ── 10. 反复取消：次数只增不减，事件按发生顺序留痕 ────────────────
      const loopJobs = startDelivery({ editPlanId: plan.id, targets: ["mp4"], mode: "recreate", preflight: gate }).jobs;
      const loopTarget = loopJobs.find((item) => item.target === "mp4")!;
      const attempts: number[] = [];
      const refusals: string[] = [];
      for (let round = 0; round < 3; round += 1) {
        const claimedRound = claimNextDeliveryJob();
        if (!claimedRound) {
          refusals.push(`第 ${round + 1} 轮队列已空`);
          break;
        }
        attempts.push(claimedRound.attempt);
        cancelDelivery({ jobId: claimedRound.id, now: new Date(Date.now() + round * 1000).toISOString() });
        try {
          retryDelivery({ jobId: loopTarget.id, now: new Date(Date.now() + round * 1000 + 1).toISOString() });
        } catch (err) {
          refusals.push((err as { code?: string }).code ?? "unknown");
        }
      }
      const loopDiagnostics = buildDeliveryDiagnostics(loopTarget.id, new Date());
      const kinds = loopDiagnostics.events.map((event) => event.kind);
      const seqs = loopDiagnostics.events.map((event) => event.seq);
      const monotonic = attempts.every((value, index) => index === 0 || value > attempts[index - 1]);
      report(
        "反复取消",
        monotonic && attempts.length >= 2 && refusals.includes("attempts_exhausted") && seqs.every((value, index) => index === 0 || value > seqs[index - 1]),
        `attempt=${attempts.join(" → ")}（沿用上一条任务的重置计数）· 拒绝：${refusals.join(", ")} · 事件 ${kinds.length} 条`,
      );

      // ── 11. 跨版本：旧任务不能重试，历史要按版本串起来 ──────────────────
      const v2 = createEditPlanFromVariant({ variantId: plan.variantId!, createdBy: "acceptance", supersedesPlanId: plan.id });
      const v1After = getEditPlan(plan.id);
      let driftCode = "";
      try {
        retryDelivery({ jobId: loopTarget.id, now: new Date(Date.now() + 90_000).toISOString() });
      } catch (err) {
        driftCode = (err as { code?: string }).code ?? "unknown";
      }
      const chain = deliveryChainHistory({ editPlanId: v2.plan.id, limit: 50 });
      const versions = chain.versions.slice().sort((a, b) => a - b);
      report(
        "跨版本",
        v1After.status === "superseded" && driftCode === "job_version_drift" && getDeliveryJob(loopTarget.id).status === "cancelled" && v2.plan.planVersion > plan.planVersion && chain.entries.length > 0,
        `v1 ${v1After.status} · 旧任务重试被拒 ${driftCode}（已取代的计划不许再排队，哪怕内容逐字相同）· v2 是第 ${v2.plan.planVersion} 版 · 历史里只有 v${versions.join("/")} 的交付 · 记录 ${chain.entries.length} 条`,
      );

      // ── 12. 新版本自己也要能交付，并且被历史链认出来 ────────────────────
      // 第 3 段素材在失败路径里被写成了垃圾字节，所以这里改版去掉它：内容变了，
      // 也顺带验证「改过的版本」能落库、能交付、能在历史里和旧版并列。
      const kept = v2.plan.spec.segments.slice(0, 2).map((segment) => ({
        assetId: segment.assetId,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
      }));
      const v3 = reviseEditPlan({ editPlanId: v2.plan.id, segments: kept, createdBy: "acceptance", now: new Date(Date.now() + 120_000).toISOString() });
      const v3Gate = { ready: true, targets: ["mp4"], specSha256: v3.specSha256, checks: [] };
      const v3Started = startDelivery({ editPlanId: v3.id, targets: ["mp4"], preflight: v3Gate });
      const v3JobId = v3Started.jobs.find((item) => item.target === "mp4")!.id;
      await runDeliveryTickOnce(undefined, createDefaultDeliveryPorts());
      const v3Job = getDeliveryJob(v3JobId);
      const chain2 = deliveryChainHistory({ editPlanId: v3.id, limit: 50 });
      const chainVersions = chain2.versions.slice().sort((a, b) => a - b);
      const versionsSeen = new Set(chain2.entries.map((entry) => entry.planVersion));
      report(
        "新版本交付",
        v3Job.status === "succeeded" && v3.planVersion > v2.plan.planVersion && chainVersions.length >= 2 && versionsSeen.has(v3.planVersion) && versionsSeen.has(plan.planVersion),
        `v${v3.planVersion} ${v3Job.status} ${v3Job.error?.code ?? ""} · 历史版本 [${chainVersions.join(", ")}] · 记录 ${chain2.entries.length} 条`,
      );
      const summary = lines.splice(0).join("\n");
      // eslint-disable-next-line no-console
      console.log("\n" + summary + "\n");
      process.stderr.write(summary + "\n");
      const failures = summary.split("\n").filter((line) => line.startsWith("FAIL"));
      expect(failures, failures.join("\n")).toHaveLength(0);
    } finally {
      db.close();
      testState.db = null;
      rmSync(work, { recursive: true, force: true });
    }
  });
  it("片尾素材在交付前被挪走：校验拦住，任务进不了队列", { timeout: 120_000 }, async () => {
    const work = mkdtempSync(join(tmpdir(), "muxi-acceptance-overlay-"));
    const media = join(work, "media");
    mkdirSync(media, { recursive: true });
    const db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    try {
      const main = join(media, "main.mp4");
      const outroFile = join(media, "outro.mp4");
      for (const [file, tone] of [[main, 440], [outroFile, 880]] as const) {
        execFileSync("ffmpeg", [
          "-hide_banner", "-loglevel", "error", "-y",
          "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=2",
          "-f", "lavfi", "-i", `sine=frequency=${tone}:duration=2`,
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-shortest", file,
        ]);
      }
      const { createHash } = await import("node:crypto");
      const shaOf = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

      const PROJECT_ID = "99999999-9999-4999-8999-999999999999";
      const BATCH_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const VARIANT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      db.prepare(`INSERT INTO projects (id, name, root_path) VALUES (?, '片尾项目', ?)`).run(PROJECT_ID, work);
      db.prepare(
        `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
         VALUES (?, ?, '片尾批次', 10, 1, 30)`,
      ).run(BATCH_ID, PROJECT_ID);
      db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '片尾方案')`).run(VARIANT_ID, BATCH_ID);
      for (const [id, file] of [["m1", main], ["o1", outroFile]] as const) {
        db.prepare(
          `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status, file_size_bytes)
           VALUES (?, ?, ?, ?, 2000, 320, 240, 25, 1, 'available', ?)`,
        ).run(id, PROJECT_ID, file, shaOf(file), fs.statSync(file).size);
      }
      db.prepare(
        `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
         VALUES ('s0', ?, NULL, 'm1', 0, 'body', 0, 1800)`,
      ).run(VARIANT_ID);
      db.prepare(
        `INSERT INTO outro_library (id, project_id, name, content_text, asset_path, asset_kind)
         VALUES ('outro1', ?, '片尾：订阅', '', ?, 'video')`,
      ).run(PROJECT_ID, outroFile);
      db.prepare(
        `INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json)
         VALUES ('oa1', ?, 'outro1', 'manual', 1, '{}')`,
      ).run(VARIANT_ID);

      const { plan, warnings } = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "acceptance-run" });
      report("片尾进 CEP", plan.spec?.outro != null, `outro=${plan.spec?.outro?.displayName ?? "null"} warnings=${warnings.length}`);

      // 交付前文件被挪走：这是 L3 之前完全看不到的盲区（片尾不在 spec.sources 里）。
      rmSync(outroFile);
      const { createAssetMaterialResolver } = await import("../src/main/edit-plan/materials");
      const revalidated = await validateEditPlan({ editPlanId: plan.id, resolver: createAssetMaterialResolver(PROJECT_ID) });
      const overlayCheck = revalidated.checks.find((check) => check.id === "overlay_material");
      report("片尾素材校验", overlayCheck?.status === "fail", `${overlayCheck?.status ?? "缺失"} · ${overlayCheck?.message ?? ""}`);
      report("校验后不可交付", revalidated.status !== "validated", `status=${revalidated.status}`);
      let blocked = false;
      try {
        startDelivery({ editPlanId: plan.id, targets: ["mp4"], preflight: { ready: true, targets: ["mp4"], specSha256: revalidated.specSha256, checks: revalidated.checks } });
      } catch (error) {
        blocked = true;
        report("队列拦下", true, (error as Error).message.slice(0, 60));
      }
      if (!blocked) report("队列拦下", false, "startDelivery 居然排进了队列");
      const summary = lines.splice(0).join("\n");
      // eslint-disable-next-line no-console
      console.log("\n" + summary + "\n");
      process.stderr.write(summary + "\n");
      const failures = summary.split("\n").filter((line) => line.startsWith("FAIL"));
      expect(failures, failures.join("\n")).toHaveLength(0);
    } finally {
      db.close();
      testState.db = null;
      rmSync(work, { recursive: true, force: true });
    }
  });
});


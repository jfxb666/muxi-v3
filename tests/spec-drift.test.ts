import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * SPEC 与代码的漂移守卫。
 *
 * 这个仓库里最常复发的一种失败不是「写错」，而是**文档说修了、代码里没有**：SPEC §25 每一轮
 * 都写「已修 N 项」，而我改代码时同样可能只改了文档、或者后来的重构把某处又改回去。
 * 人肉比对 70 个小节不现实，所以把「哪个结论对应哪个符号」写成表：
 *
 * - `must`：文件里必须出现这段文本（结论的落地形态）；
 * - `absent`：文件里必须**不**出现（被推翻的旧做法）。
 *
 * 断言失败有两只可能：代码被改回去了，或者文档在撒谎。两种都必须停下来查，不能放宽断言。
 */

const ROOT = join(__dirname, "..");

interface Claim {
  section: string;
  statement: string;
  file: string;
  must?: string;
  absent?: string;
  mustNotExist?: boolean;
}

const CLAIMS: Claim[] = [
  {
    section: "§25.39",
    statement: "失败项的报告是固定形状的纯文本，而不是拼在卡片里的一句话",
    file: "src/renderer/src/lib/delivery-report.ts",
    must: "export function buildCheckReport",
  },
  {
    section: "§25.43",
    statement: "对比基线可以选链上任意版本，而不是只有上一版",
    file: "src/renderer/src/lib/plan-chain-compare.ts",
    must: "export function defaultBaselineId",
  },
  {
    section: "§25.48",
    statement: "预检的时效由服务层算出年龄，界面不复算",
    file: "src/renderer/src/lib/preflight-view.ts",
    must: "export const PREFLIGHT_STALE_MINUTES",
  },
  {
    section: "§25.52",
    statement: "入参契约只有一份，并由编译期锁逐 channel 校验",
    file: "src/main/ipc/register-delivery-ipc.ts",
    must: "type LockInput<",
  },
  {
    section: "§25.54",
    statement: "锁的粒度是 channel，`editPlans:lock` 也在其中",
    file: "src/main/ipc/register-delivery-ipc.ts",
    must: '"muxi:editPlans:lock": "lock"',
  },
  {
    section: "§25.56",
    statement: "改名失败要单独记事件，不能报成「已隔离」",
    file: "src/main/services/delivery-service.ts",
    must: "orphan_quarantine_failed",
  },
  {
    section: "§25.57",
    statement: "MP4 交付要独立核对磁盘，而不是替端口背书",
    file: "src/main/services/delivery-qa.ts",
    must: "mp4_output_present",
  },
  {
    section: "§25.58",
    statement: "recreate 的重置必须带状态谓词",
    file: "src/main/services/delivery-service.ts",
    must: "WHERE id = ? AND status IN ('succeeded','failed','cancelled')",
  },
  {
    section: "§25.60",
    statement: "缺状态谓词的写入有冻结基线，只许减不许增",
    file: "tests/delivery-terminal-writes.test.ts",
    must: "UNGUARDED_STATUS_WRITES_BASELINE",
  },
  {
    section: "§25.61",
    statement: "render_jobs 的状态写入全部走 transitionJobRow",
    file: "src/main/services/render-service.ts",
    must: "function transitionJobRow",
  },
  {
    section: "§25.63",
    statement: "动态拼 SET 不再能写状态（类型层面排除）",
    file: "src/main/services/render-service.ts",
    must: 'Omit<RenderJobRow, "id" | "status" | "created_at">',
  },
  {
    section: "§25.64",
    statement: "workflow_runs 的状态写入统一走 setRunStatus",
    file: "src/main/workflows/workflow-service.ts",
    must: "function setRunStatus",
  },
  {
    section: "§25.67",
    statement: "审计只报不修，且三类不一致都有名字",
    file: "src/main/services/delivery-consistency.ts",
    must: "succeeded_without_artifact",
  },
  {
    section: "§25.69",
    statement: "诊断包内嵌同项目审计",
    file: "src/main/services/delivery-diagnostics.ts",
    must: "audit: auditDeliveryJobs(",
  },
  {
    section: "§25.70",
    statement: "主路径自检覆盖自检与诊断包两行",
    file: "tests/acceptance-run.test.ts",
    must: '"诊断包",',
  },
  {
    section: "§25.24",
    statement: "场景检测模块已被实测否掉并删除，不该再出现",
    file: "src/main/services/mp4-scene-probe.ts",
    mustNotExist: true,
  },
];

describe("SPEC 结论与代码的对应关系", () => {
  it("每一条「已修」都能在代码里找到落地形态", () => {
    const missing: string[] = [];
    for (const claim of CLAIMS) {
      if (claim.mustNotExist) {
        let exists = true;
        try {
          readFileSync(join(ROOT, claim.file), "utf8");
        } catch {
          exists = false;
        }
        if (exists) missing.push(`${claim.section} 文件仍存在 ${claim.file} —— ${claim.statement}`);
        continue;
      }
      const text = readFileSync(join(ROOT, claim.file), "utf8");
      if (claim.must && !text.includes(claim.must)) {
        missing.push(`${claim.section} 缺少 ${claim.must}（${claim.file}）—— ${claim.statement}`);
      }
      if (claim.absent && text.includes(claim.absent)) {
        missing.push(`${claim.section} 仍出现 ${claim.absent}（${claim.file}）—— ${claim.statement}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("SPEC 文件本身存在这些小节编号，避免断言指向不存在的段落", () => {
    const spec = readFileSync(join(ROOT, "docs", "Spec", "SPEC-10-edit-plan-and-dual-delivery.md"), "utf8");
    const absentSections = CLAIMS.map((claim) => claim.section).filter((section) => !new RegExp("^#{2,3} " + section.slice(1) + " ", "m").test(spec));
    expect(absentSections).toEqual([]);
  });
});

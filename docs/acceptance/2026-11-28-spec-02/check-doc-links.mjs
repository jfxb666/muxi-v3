// 文档内路径引用完整性检查（SPEC-02）
// 用对象：检查 AGENTS.md、台账、docs/Spec/*、handbook、handoff prompt 里用反引号标出的
// 仓库内路径是否真实存在。无法解析的占位符（含 "<"）与已知的未来产物路径会被跳过。
// 用法：node docs/acceptance/2026-11-28-spec-02/check-doc-links.mjs
import fs from "node:fs";

const files = [
  "AGENTS.md",
  "docs/product/MUXI_PROJECT_MANAGEMENT_AND_ROADMAP_2026-11-28.md",
  "docs/Spec/README.md",
  "docs/Spec/SPEC-01-packaged-smoke-and-ci-coverage.md",
  "docs/Spec/SPEC-01b-e2e-typecheck.md",
  "docs/Spec/SPEC-02-docs-governance.md",
  "docs/Spec/SPEC-03-jianying-real-machine-acceptance.md",
  "docs/CHATGPT_DEVELOPMENT_HANDBOOK.md",
  "docs/agent/MUXI_LOCAL_AGENT_HANDOFF_PROMPT.md",
  "docs/product/MUXI_IMPLEMENTATION_ROADMAP_AND_GAP_TASKS.md",
];

// SPEC-03 执行时才会生成的产物，允许暂时不存在。
const futurePaths = new Set([
  "docs/acceptance/2026-11-28-spec-03/root_meta_info.before.json",
]);

const pattern = /`([A-Za-z0-9_./-]*\.(?:md|ts|tsx|json|yml|cjs|png|log))`/g;
let missing = 0;
let checked = 0;

for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  const seen = new Set();
  for (const match of source.matchAll(pattern)) {
    const candidate = match[1].replace(/^\.\//, "");
    if (!/^(docs|src|e2e|tests|scripts|tools|\.github|out-ci)/.test(candidate)) continue;
    if (candidate.includes("<") || seen.has(candidate)) continue;
    seen.add(candidate);
    checked += 1;
    if (futurePaths.has(candidate)) {
      console.log(`FUTURE\t${file}\t${candidate}`);
      continue;
    }
    if (!fs.existsSync(candidate)) {
      console.log(`MISSING\t${file}\t${candidate}`);
      missing += 1;
    }
  }
}

console.log(`checked=${checked} missing=${missing}`);
process.exitCode = missing === 0 ? 0 : 1;

# 历史验收材料勘误（EVIDENCE_ERRATA）

- 记录日期：2026-11-27
- 勘误对象：`docs/ux-v0.2.2-execution-log.md` 中的主题断言，以及 `docs/*-screenshots/`、`docs/ui-acceptance-*/`、`docs/acceptance/2026-11-24-local-agent/` 下的历史截图证据
- 处理方式：**只登记，不篡改**。不删除、不改名、不重压缩任何截图；`docs/ux-v0.2.2-execution-log.md` 原文逐字保留，仅在过期断言后加一行勘误指针
- 复现环境：Windows，仓库根目录 `D:/zcode workspace/muxi -v3/muxi-v3`；只用 Node 内置 `fs`/`path` 读 PNG 头，未安装新依赖
- 本次未做的事：未运行 `npm run e2e`/`npm run pack`，未重新采集任何截图，因此本文所有"现状"结论仅限代码与已有文件的静态核验

## 0. 结论先行

| # | 问题 | 实测事实 | 对旧结论的影响 |
|---|---|---|---|
| 1 | execution-log 断言"仓库无亮色主题实现" | `theme.css` 有 `data-muxi-theme="light"` / `data-resolved-theme="light"` 两套亮色规则，`AppShell.tsx` 有主题切换按钮并有对应 e2e | 该断言已过期，不能再用它论证"产品只有暗色主题" |
| 2 | 文件名 `1440x900` 与真实像素不符 | 名字含 `1440x900` 的 296 个 PNG 中，**83 个真实是 1424×835**，213 个是 1440×900 | 这 83 张不能证明"在 1440×900 视口下验收通过" |
| 3 | 只有 before，没有 after | `*-after.png` 全仓 **0 个**；`*before*.png` 29 个 | 所有"前后对照"类结论缺少可核对的成对证据 |

> 总判定：**这些材料不能再被当作"能力已验证"的证据**（详见第 5 节）。它们仍然可以作为"当时界面长这样"的历史现状存档。

## 1. 复现命令与真实输出

以下命令均在仓库根目录执行，输出为本次记录时的真实结果。

**1.1 总量与后缀计数**

```bash
cd "D:/zcode workspace/muxi -v3/muxi-v3"
find docs -name '*.png' | wc -l            # 714
find docs -name '*-after.png' | wc -l      # 0
find docs -name '*before*.png' | wc -l     # 29
find docs -name '*1440x900*.png' | wc -l   # 296
```

仓库范围（排除 `node_modules`/`.git`/`out`/`dist`）的 after 计数同样是 0：

```bash
find . -path ./node_modules -prune -o -path ./.git -prune -o -path ./out -prune -o -path ./dist -prune -o -name '*-after.png' -print | wc -l   # 0
```

**1.2 按尺寸档位核对"文件名 vs 真实像素"**

```bash
node -e 'const fs=require("fs"),path=require("path");const rows=[];(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())w(p);else if(e.name.endsWith(".png")){const b=fs.readFileSync(p);rows.push({p:p,w:b.readUInt32BE(16),h:b.readUInt32BE(20)});}}})("docs");for(const t of ["1440x900","1280x800","640x800","1120x720"]){const c=rows.filter(r=>r.p.indexOf(t)>=0);console.log(t,"named",c.length,"match",c.filter(r=>r.w+"x"+r.h===t).length);}'
```

```
1440x900 named 296 match 213
1280x800 named 134 match 134
640x800 named 92 match 92
1120x720 named 14 match 14
```

**1.3 全量自检（逐个 PNG 比对文件名里的 `<w>x<h>` 与 IHDR）**

```bash
node -e 'const fs=require("fs"),path=require("path");let bad=0,n=0;(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())w(p);else if(e.name.endsWith(".png")){const m=/(-|_)(\d{2,5})x(\d{2,5})(-|\.)/.exec(e.name);if(!m)continue;n++;const b=fs.readFileSync(p);const W=b.readUInt32BE(16),H=b.readUInt32BE(20);if(W!==Number(m[2])||H!==Number(m[3])){bad++;if(bad<=5)console.log("MISMATCH",p,W+"x"+H);}}}})("docs");console.log("checked",n,"mismatch",bad);'
```

```
MISMATCH docs\acceptance\2026-11-24-local-agent\e2e-baseline\e2e-baseline\a11y-semantics\01-error-banner-close-1440x900.png 1424x835
MISMATCH docs\acceptance\2026-11-24-local-agent\e2e-baseline\e2e-baseline\a11y-semantics\02-progressbar-semantics-1440x900.png 1424x835
MISMATCH docs\acceptance\2026-11-24-local-agent\e2e-baseline\e2e-baseline\a11y-semantics\03-page-help-modal-1440x900.png 1424x835
MISMATCH docs\acceptance\2026-11-24-local-agent\e2e-baseline\e2e-baseline\appshell-running-tasks\01-running-count-1440x900.png 1424x835
MISMATCH docs\acceptance\2026-11-24-local-agent\e2e-baseline\e2e-baseline\appshell-running-tasks\02-task-center-1440x900.png 1424x835
checked 668 mismatch 83
```

**1.4 单文件抽查**

```bash
node -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' docs/c01-screenshots/01-clip-deleted-1440x900.png   # 1424x835
node -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' docs/b01-screenshots/01-projects-list-1440x900.png  # 1440x900
node -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' docs/p0b-screenshots/projects-1440x900-dark-before.png  # 1440x900
```

**1.5 `docs/*-screenshots/` 逐目录统计**

```bash
node -e 'const fs=require("fs");const dirs=fs.readdirSync("docs").filter(d=>/-screenshots$/.test(d)).sort();for(const d of dirs){const rows=[];for(const f of fs.readdirSync("docs/"+d)){if(!f.endsWith(".png"))continue;const b=fs.readFileSync("docs/"+d+"/"+f);rows.push({f:f,w:b.readUInt32BE(16),h:b.readUInt32BE(20)});}const n=rows.filter(r=>r.f.indexOf("1440x900")>=0);console.log(d,"png="+rows.length,"named1440="+n.length,"real1440="+n.filter(r=>r.w===1440).length,"real1424x835="+n.filter(r=>r.w===1424&&r.h===835).length,"after="+rows.filter(r=>r.f.endsWith("-after.png")).length,"before="+rows.filter(r=>r.f.indexOf("-before")>=0).length);}'
```

```
b01-screenshots png=5 named1440=4 real1440=4 real1424x835=0 after=0 before=0
b02-screenshots png=2 named1440=1 real1440=0 real1424x835=1 after=0 before=0
b03-screenshots png=4 named1440=3 real1440=0 real1424x835=3 after=0 before=0
b04-screenshots png=3 named1440=2 real1440=0 real1424x835=2 after=0 before=0
b05-screenshots png=4 named1440=3 real1440=0 real1424x835=3 after=0 before=0
b06-screenshots png=4 named1440=4 real1440=0 real1424x835=4 after=0 before=0
b07-screenshots png=5 named1440=4 real1440=0 real1424x835=4 after=0 before=0
b08-screenshots png=5 named1440=5 real1440=0 real1424x835=5 after=0 before=0
b10-screenshots png=4 named1440=0 real1440=0 real1424x835=0 after=0 before=0
c01-screenshots png=7 named1440=6 real1440=0 real1424x835=6 after=0 before=0
c02-screenshots png=3 named1440=2 real1440=0 real1424x835=2 after=0 before=0
c03-screenshots png=3 named1440=3 real1440=0 real1424x835=3 after=0 before=0
p0b-screenshots png=84 named1440=43 real1440=43 real1424x835=0 after=0 before=14
```

**1.6 失真文件按顶层目录分布（合计 83）**

```bash
node -e 'const fs=require("fs"),path=require("path");const m={};(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())w(p);else if(e.name.endsWith(".png")&&e.name.indexOf("1440x900")>=0){const b=fs.readFileSync(p);const W=b.readUInt32BE(16),H=b.readUInt32BE(20);if(W!==1440||H!==900){const k=p.split(path.sep)[1];m[k]=(m[k]||0)+1;}}}})("docs");let t=0;for(const k of Object.keys(m).sort()){t+=m[k];console.log(k,m[k]);}console.log("TOTAL",t);'
```

```
acceptance 45
b02-screenshots 1
b03-screenshots 3
b04-screenshots 2
b05-screenshots 3
b06-screenshots 4
b07-screenshots 4
b08-screenshots 5
c01-screenshots 6
c02-screenshots 2
c03-screenshots 3
ui-acceptance-batchA-2026-11-21 1
ui-acceptance-final-2026-11-21 1
ui-acceptance-final-v0.1.7 1
ui-acceptance-v0.2.0-final 1
ui-acceptance-v0.2.1-final 1
TOTAL 83
```

## 2. 问题 1：execution-log 的"无亮色主题"断言已过期

**原文（保留，不删改）**：`docs/ux-v0.2.2-execution-log.md:82`

> `- **仅暗色主题**（color-scheme: dark），仓库无亮色主题实现；按任务书"以项目实际支持为准"，本轮不新增亮色主题。`

同一断言在 `docs/ux-v0.2.2-execution-log.md:216` 的"已知限制与遗留风险"第 1 条重复出现。本次只按边界要求在 :82 处加指针，:216 处不加改，由本条记录覆盖。

**现状证据（代码存在性）**

```bash
sed -n '5272p;5321p' src/renderer/src/styles/theme.css
grep -nE 'html\[data-(muxi|resolved)-theme="light"\]' src/renderer/src/styles/theme.css | head -3
grep -n 'theme-toggle\|resolvedTheme' src/renderer/src/components/AppShell.tsx
wc -l src/renderer/src/styles/theme.css
```

```
html[data-muxi-theme="light"] { color-scheme:light; }
html[data-resolved-theme="light"] {
5272:html[data-muxi-theme="light"] { color-scheme:light; }
5321:html[data-resolved-theme="light"] {
5350:html[data-resolved-theme="light"] body {
115:  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
131:    document.documentElement.dataset.resolvedTheme = themeMode === "system" ? resolvedTheme : themeMode;
132:  }, [themeMode, resolvedTheme]);
436:            <button type="button" className="mui-theme-toggle" data-testid="theme-toggle"
5544 src/renderer/src/styles/theme.css
```

- `src/renderer/src/styles/theme.css:5272`、`:5321` 之后的 5321–5348 行是完整的亮色 token 集（`--app-bg:#F1F4F8`、`--panel-bg:#FFFFFF`、`--color-text:#172235` 等），不是空壳；
- `src/renderer/src/components/AppShell.tsx:115` 维护 `themeMode`（system/light/dark），`:131` 写入 `documentElement.dataset.resolvedTheme`，`:436` 是顶栏"外观"切换按钮（`data-testid="theme-toggle"`）；
- `e2e/appshell-mode-theme.spec.ts:52-53` 直接断言 `html` 的 `data-muxi-theme`/`data-resolved-theme` 为 `light`，说明亮色主题是被测试覆盖的既有能力，不是装饰性 CSS。

**同段另一个过期数字**：`docs/ux-v0.2.2-execution-log.md:81` 称 `theme.css` "共 2,837 行"，实测 5,544 行（见上面 `wc -l`）。该数字属于同一段落的时间快照，不应再被当作当前值引用。

**影响**：这条断言的用途是"按任务书，以项目实际支持为准，不做亮色主题"。既然仓库已有亮色主题实现与切换入口，用它来论证"产品不支持亮色主题"或"不必做亮色验收"的前提不成立；任何以它为依据的产品/验收决策都需要重新判断。

**未验证部分（须明说）**：本次没有运行 e2e，也没有采集任何亮色主题截图。因此这里只主张"仓库存在亮色主题实现与切换路径"，**不主张"亮色主题的视觉质量已验收"**。

## 3. 问题 2：文件名 `1440x900` 与真实像素不符（1424×835）

**事实**（见 1.2/1.4/1.5/1.6 的命令输出）：

- 文件名含 `1440x900` 的 PNG 共 **296** 个；其中真实 1440×900 的 **213** 个，真实 **1424×835** 的 **83** 个；
- 失真只出现在这一档：`1280x800` 134 个、`640x800` 92 个、`1120x720` 14 个全部与文件名一致；
- 83 个失真文件的分布：`docs/acceptance/**` 45 个、`docs/b02…b08/c01…c03-screenshots` 33 个、`docs/ui-acceptance-{batchA,final-2026-11-21,final-v0.1.7,v0.2.0-final,v0.2.1-final}` 各 1 个；
- 差值是固定的：1440−1424 = 16（左右各 8），900−835 = 65。

**采集口径的旁证（不是结论，只是可核对的位置）**：现有 e2e 规格在截图前调用窗口内容区尺寸接口，例如 `e2e/project-rename.spec.ts:190`、`e2e/candidates-shortcuts.spec.ts:200`、`e2e/native-confirm-migration.spec.ts:317` 都是 `win?.setContentSize(1440, 900)`，之后 `page.screenshot(...)` 直接写成 `...-1440x900.png`。同一仓库里走这条路径产出的 `docs/p0b-screenshots/`（43 张）与 `docs/b01-screenshots/`（4 张）实测就是 1440×900。

因此"1424×835"不是平台必然（推断，未复跑验证）：更可能是那一批采集时**窗口外框尺寸与内容区/视口尺寸被混用**——文件名记的是期望的内容区尺寸，落盘的是实际视口。**这一点是推断，本文不给因果结论；能确认的只有"文件名与真实像素不一致"这个事实。**

**影响**：

1. 这 83 张不能用来证明"在 1440×900 视口下通过验收"：实际取证视口比名字小 16×65 像素，1440 附近的断点、换行、横向溢出、右侧留白相关结论都可能不同；
2. 依赖文件名做统计或汇总的表格（含历史验收报告里的"7 页 × 2 尺寸"一类描述）会把 1424×835 当成 1440×900 计数，统计口径失真；
3. 同一批材料里 `docs/b01-screenshots` 的 4 张又确实是 1440×900，说明这批材料的采集路径不统一——**文件名无法自证其真伪**，这是最需要修正的地方。

## 4. 问题 3：`*-after.png` 为 0，只有 before 没有 after

**事实**（见 1.1/1.5）：

- `docs` 下 `*-after.png`：**0**；全仓（排除 `node_modules`/`.git`/`out`/`dist`）也是 **0**；
- `*before*.png`：**29** 个，构成为 `docs/p0b-screenshots/` 14 个、`docs/acceptance/2026-11-24-local-agent/e2e-baseline/e2e-baseline/ux00-inventory/` 14 个、`docs/p0-update-settings-before.png` 1 个；
- 目录 `docs/acceptance/2026-11-24-local-agent/jianying-validation/playwright-output/p0-business-creates-a-proj-cfece-estores-state-after-restart/` 里的 "after" 是**目录名**，不是 after 截图，不计入。

**影响**：

1. 所有"前后对照"式结论（布局无跳动、对比度不变、某问题已修复、状态色语义一致）在当前仓库里**没有成对证据可核对**，只剩单边 before；
2. before 截图的合理用途只剩"当时的现状记录"和"问题定位线索"；它不能证明任何改动生效；
3. 因此历史文档中基于"before/after 对照"得出的验收结论，应视为**未取证**，而不是"已验证"。

## 5. 这些材料不能再被当作能力已验证的证据

**明确判定**：`docs/*-screenshots/`、`docs/ui-acceptance-*/`、`docs/acceptance/2026-11-24-local-agent/` 下现存截图，**不得再作为"功能/UI 能力已验证通过"的证据**引用，包括但不限于：发布验收、回归结论、"某问题已修复"、"在 1440×900 下无溢出"、"暗色/亮色主题已验证"。

它们**仍然可以**作为：

- 历史现状存档（"当时界面长这样"）；
- 缺陷定位线索（哪一页在哪一轮出现过什么问题）；
- 重新取证的对照参照物（但对照必须重新采集 after，且不得直接拿旧 before 与新 after 拼成"对照证据"，除非视口/主题/构建版本一致并注明）。

要把证据力恢复到"验证级"，必须按第 6 节重新采集，并按第 7 节把自检输出贴进验收文档。

## 6. 今后截图证据的硬要求（缺一即视为无效）

1. **像素诚实**：文件名中的 `<w>x<h>` 必须等于 PNG IHDR 实测宽高，且该值必须是**视口（page viewport）尺寸**，不是窗口外框尺寸。采集后必须回读校验，不允许"按期望尺寸命名"。
2. **Before/After 成对**：同一场景、同一视口、同一主题，成对命名 `<nn>-<scene>-<w>x<h>-<theme>-before.png` / `-after.png`；除被验证的变量外不得有第二个差异（构建设置、DPI、字体缩放、数据种子都要一致）。
3. **主题写进文件名**：现有 dark/light 两套主题，未标注 `-dark-`/`-light-` 的截图不得作为验收证据；同一对 before/after 必须同主题。
4. **每份证据附自检输出**：把第 7 节的校验命令与输出贴进验收文档，`mismatch` 必须为 0（或逐条列出例外与原因）。
5. **采集环境写清**：视口尺寸、DPR/系统缩放、构建产物或版本号、采集命令（含截图规格名）。
6. **不做文件名美化**：不得批量改名/重压缩让统计"变好看"；要修就重新采集。已经失真的历史文件按本文件登记即可。

## 7. 可复制的自检脚本

**A. 全量比对（建议每次验收跑一次，`mismatch` 必须为 0）**

```bash
node -e 'const fs=require("fs"),path=require("path");let bad=0,n=0;(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())w(p);else if(e.name.endsWith(".png")){const m=/(-|_)(\d{2,5})x(\d{2,5})(-|\.)/.exec(e.name);if(!m)continue;n++;const b=fs.readFileSync(p);const W=b.readUInt32BE(16),H=b.readUInt32BE(20);if(W!==Number(m[2])||H!==Number(m[3])){bad++;console.log("MISMATCH",p,W+"x"+H);}}}})("docs");console.log("checked",n,"mismatch",bad);'
```

本次跑基线：`checked 668 mismatch 83`（83 即第 3 节那批历史文件；新增证据必须 0）。

**B. 单文件核对**

```bash
node -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' <path/to/shot.png>
```

## 8. 为什么不删除旧文件

1. **删除会销毁"当时确实这么记录过"的证据**：后续无法区分是"记录写错"还是"实现回退"，勘误也就失去依据。
2. **引用会断**：`docs/ux-v0.2.2-execution-log.md`、`docs/p0b-visual-comparison.md` 等多份文档直接指向这些路径与文件名，改名/删除会让历史文档变成死链，读者无法自查。
3. **二进制不能改**：重新压缩或裁剪会改变文件内容，既可能掩盖真实像素，也会让任何 hash/审计失效；而"只改文件名"又会破坏引用并制造新的不实命名。
4. **正确做法是叠加而不是覆写**：勘误登记（本文件）+ 在源头断言处加指针，保留原文，让"当时的说法"和"现在的判定"并存且可区分。

## 9. 本次改动的边界

- 新增：`docs/acceptance/EVIDENCE_ERRATA.md`（本文件）
- 修改：`docs/ux-v0.2.2-execution-log.md` 仅在 :82 后新增 1 行勘误指针（外加 1 行空行分隔），原文逐字未改；`git diff --stat` 为 **+2 / -0**
- 未做：未删除/改名/重采样任何 PNG；未改 e2e、未改产品代码、未改其他文档；未 commit、未 push、未切分支

## 10. 复核记录

| 项目 | 值 |
|---|---|
| 记录日期 | 2026-11-27 |
| 分支 | `fix/muxi-review-remediations-v1` |
| 工具 | Node 内置 `fs`（PNG IHDR 偏移 16/20） |
| 统计基线 | PNG 714 / named-1440x900 296（真实 1440×900 213、1424×835 83）/ after 0 / before 29 |
| 代码核验 | `theme.css` 5544 行；亮色规则见 :5272、:5321；切换入口 `AppShell.tsx:115/131/436`；e2e `appshell-mode-theme.spec.ts:52-53` |

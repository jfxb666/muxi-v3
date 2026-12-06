import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowRight, FileImage, Film, Layers, Plus, Save, Trash2, Upload, X } from "lucide-react";
import { PageHeader, Panel, PanelHead, NoticeBanner, ErrorBanner } from "../components/ui";

type IpcResult = { ok: boolean; data?: unknown; error?: string };
type TemplateRow = {
  id: string; project_id: string | null; name: string; description: string; asset_path: string;
  asset_kind: "image" | "video"; content_tags_json: string; version: number;
};
type OutroRow = {
  id: string; project_id: string | null; name: string; content_text: string; asset_path: string | null;
  asset_kind: "text" | "image" | "video"; content_tags_json: string; version: number;
};

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw || "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

function inferAssetKind(path: string): "image" | "video" {
  return /\.(png|jpe?g|webp|gif)$/i.test(path) ? "image" : "video";
}

export function PackagingPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const fieldStyle = { background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" };
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [outros, setOutros] = useState<OutroRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [templateEditing, setTemplateEditing] = useState<string | null>(null);
  const [outroEditing, setOutroEditing] = useState<string | null>(null);
  const [templateForm, setTemplateForm] = useState({ name: "", description: "", assetPath: "", assetKind: "image" as "image" | "video", tags: "" });
  const [outroForm, setOutroForm] = useState({ name: "", contentText: "", assetPath: "", assetKind: "text" as "text" | "image" | "video", tags: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [templateResult, outroResult] = await Promise.all([
      window.muxi.templates.list({ projectId }) as Promise<IpcResult>,
      window.muxi.outros.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (templateResult.ok) setTemplates((templateResult.data as TemplateRow[]) || []);
    else setError(templateResult.error || "模板库加载失败");
    if (outroResult.ok) setOutros((outroResult.data as OutroRow[]) || []);
    else setError(outroResult.error || "片尾库加载失败");
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const chooseAsset = async (kind: "template" | "outro") => {
    const result = (await window.muxi.packaging.chooseAsset({ kind })) as IpcResult;
    if (!result.ok) { setError(result.error || "选择素材失败"); return; }
    const selected = typeof result.data === "string" ? result.data : "";
    if (!selected) return;
    if (kind === "template") {
      setTemplateForm((current) => ({ ...current, assetPath: selected, assetKind: inferAssetKind(selected) }));
    } else {
      setOutroForm((current) => ({ ...current, assetPath: selected, assetKind: inferAssetKind(selected) }));
    }
  };

  const submitTemplate = async () => {
    if (!templateForm.name.trim() || !templateForm.assetPath) { setError("模板名称和素材文件不能为空"); return; }
    setBusy(true); setError(null); setNotice(null);
    const payload = {
      name: templateForm.name, description: templateForm.description, assetPath: templateForm.assetPath,
      assetKind: templateForm.assetKind, contentTags: templateForm.tags.split(/[，,]/).map((item) => item.trim()).filter(Boolean),
    };
    const result = (await (templateEditing
      ? window.muxi.templates.update({ projectId: projectId!, templateId: templateEditing, ...payload })
      : window.muxi.templates.create({ projectId: null, ...payload })) as IpcResult);
    setBusy(false);
    if (!result.ok) { setError(result.error || "模板保存失败"); return; }
    setNotice(templateEditing ? "模板已更新；已分配到旧成片的版本快照不会改变。" : "模板已添加到本机模板库。");
    setTemplateEditing(null);
    setTemplateForm({ name: "", description: "", assetPath: "", assetKind: "image", tags: "" });
    await load();
  };

  const editTemplate = (item: TemplateRow) => {
    setTemplateEditing(item.id);
    setTemplateForm({
      name: item.name, description: item.description, assetPath: item.asset_path, assetKind: item.asset_kind,
      tags: parseTags(item.content_tags_json).join("，"),
    });
  };

  const disableTemplate = async (item: TemplateRow) => {
    const result = (await window.muxi.templates.update({
      projectId: projectId!, templateId: item.id, name: item.name, description: item.description, assetPath: item.asset_path,
      assetKind: item.asset_kind, contentTags: parseTags(item.content_tags_json), enabled: false,
    }) as IpcResult);
    if (!result.ok) { setError(result.error || "停用模板失败"); return; }
    setNotice("模板已从可选库中停用；历史分配快照保留。");
    await load();
  };

  const submitOutro = async () => {
    if (!outroForm.name.trim() || (!outroForm.contentText.trim() && !outroForm.assetPath)) {
      setError("片尾名称不能为空，并且至少需要文案或素材文件"); return;
    }
    setBusy(true); setError(null); setNotice(null);
    const payload = {
      name: outroForm.name, contentText: outroForm.contentText, assetPath: outroForm.assetPath || null,
      assetKind: outroForm.assetKind, contentTags: outroForm.tags.split(/[，,]/).map((item) => item.trim()).filter(Boolean),
    };
    const result = (await (outroEditing
      ? window.muxi.outros.update({ projectId: projectId!, outroId: outroEditing, ...payload })
      : window.muxi.outros.create({ projectId: null, ...payload })) as IpcResult);
    setBusy(false);
    if (!result.ok) { setError(result.error || "片尾保存失败"); return; }
    setNotice(outroEditing ? "片尾已更新；历史分配快照不会改变。" : "片尾已添加到本机片尾库。");
    setOutroEditing(null);
    setOutroForm({ name: "", contentText: "", assetPath: "", assetKind: "text", tags: "" });
    await load();
  };

  const editOutro = (item: OutroRow) => {
    setOutroEditing(item.id);
    setOutroForm({
      name: item.name, contentText: item.content_text, assetPath: item.asset_path || "", assetKind: item.asset_kind,
      tags: parseTags(item.content_tags_json).join("，"),
    });
  };

  const disableOutro = async (item: OutroRow) => {
    const result = (await window.muxi.outros.update({
      projectId: projectId!, outroId: item.id, name: item.name, contentText: item.content_text, assetPath: item.asset_path,
      assetKind: item.asset_kind, contentTags: parseTags(item.content_tags_json), enabled: false,
    }) as IpcResult);
    if (!result.ok) { setError(result.error || "停用片尾失败"); return; }
    setNotice("片尾已从可选库中停用；历史分配快照保留。");
    await load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Layers}
        title="模板与片尾库"
        subtitle="管理本机可复用的包装模板与片尾文案。模板全程铺满展示，片尾作为独立轨追加；配置完成后点击右侧按钮进入双交付导出（MP4 + 剪映多时间线草稿）。"
        actions={projectId ? (
          <button
            type="button"
            className="mui-btn mui-btn-primary"
            onClick={() => navigate(`/project/${projectId}/export`)}
            data-testid="packaging-goto-export"
          >
            前往交付导出（MP4 / 剪映草稿）
            <ArrowRight size={14} />
          </button>
        ) : undefined}
      />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {notice && <NoticeBanner>{notice}</NoticeBanner>}
      <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
        <Panel>
          <PanelHead title={templateEditing ? "编辑模板" : "添加模板"} meta="支持图片/动态视频；导出时写入草稿的模板末轨" />
          <div className="space-y-3 p-4">
            <label className="block text-xs">模板名称<input className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={templateForm.name} onChange={(e) => setTemplateForm((v) => ({ ...v, name: e.target.value }))} placeholder="例如：热播短剧全程包装" /></label>
            <label className="block text-xs">说明<input className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={templateForm.description} onChange={(e) => setTemplateForm((v) => ({ ...v, description: e.target.value }))} placeholder="模板用途或品牌说明" /></label>
            <div className="flex gap-2 items-center">
              <input className="flex-1 min-w-0 px-3 py-2 rounded text-sm" style={fieldStyle} value={templateForm.assetPath} readOnly placeholder="请选择模板图片/视频文件" />
              <button className="mui-btn" onClick={() => void chooseAsset("template")}><Upload size={14} /> 选择素材</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs">素材类型<select className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={templateForm.assetKind} onChange={(e) => setTemplateForm((v) => ({ ...v, assetKind: e.target.value as "image" | "video" }))}><option value="image">图片</option><option value="video">动态视频</option></select></label>
              <label className="block text-xs">内容标签<input className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={templateForm.tags} onChange={(e) => setTemplateForm((v) => ({ ...v, tags: e.target.value }))} placeholder="冲突、情感、热播" /></label>
            </div>
            <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>展示方式：全程展示 · 变量：项目名称自动绑定</div>
            <div className="flex gap-2">
              <button className="mui-btn mui-btn-primary" disabled={busy} onClick={() => void submitTemplate()}><Save size={14} /> {templateEditing ? "保存修改" : "添加模板"}</button>
              {templateEditing && <button className="mui-btn" onClick={() => { setTemplateEditing(null); setTemplateForm({ name: "", description: "", assetPath: "", assetKind: "image", tags: "" }); }}><X size={14} /> 取消</button>}
            </div>
          </div>
          <div className="border-t p-4 space-y-2" style={{ borderColor: "var(--color-border)" }}>
            <div className="text-xs font-semibold">可用模板（{templates.length}）</div>
            {templates.length === 0 ? <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>还没有模板，请先添加。</div> : templates.map((item) => (
              <div key={item.id} className="flex items-center gap-3 rounded-lg p-3" style={{ background: "var(--color-surface-raised)" }}>
                {item.asset_kind === "image" ? <FileImage size={18} /> : <Film size={18} />}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{item.name} <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>v{item.version} · 全程展示策略</span></div>
                  <div className="text-xs truncate" style={{ color: "var(--color-text-muted)" }}>{item.asset_path}</div>
                </div>
                <button className="mui-btn" onClick={() => editTemplate(item)}>编辑</button>
                <button className="mui-btn" onClick={() => void disableTemplate(item)}><Trash2 size={13} /> 停用</button>
              </div>
            ))}
          </div>
        </Panel>

        <Panel>
          <PanelHead title={outroEditing ? "编辑片尾" : "添加片尾"} meta="支持文案/图片/动态素材，批量生产时可轮换分配" />
          <div className="space-y-3 p-4">
            <label className="block text-xs">片尾名称<input className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={outroForm.name} onChange={(e) => setOutroForm((v) => ({ ...v, name: e.target.value }))} placeholder="例如：完整版引导" /></label>
            <label className="block text-xs">片尾文案<textarea className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} rows={3} value={outroForm.contentText} onChange={(e) => setOutroForm((v) => ({ ...v, contentText: e.target.value }))} placeholder="点击下方链接，观看完整版剧情" /></label>
            <div className="flex gap-2 items-center">
              <input className="flex-1 min-w-0 px-3 py-2 rounded text-sm" style={fieldStyle} value={outroForm.assetPath} readOnly placeholder="可选：选择片尾图片/视频文件" />
              <button className="mui-btn" onClick={() => void chooseAsset("outro")}><Upload size={14} /> 选择素材</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs">素材类型<select className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={outroForm.assetKind} onChange={(e) => setOutroForm((v) => ({ ...v, assetKind: e.target.value as "text" | "image" | "video" }))}><option value="text">仅文案</option><option value="image">图片</option><option value="video">动态视频</option></select></label>
              <label className="block text-xs">内容标签<input className="mt-1 w-full px-3 py-2 rounded text-sm" style={fieldStyle} value={outroForm.tags} onChange={(e) => setOutroForm((v) => ({ ...v, tags: e.target.value }))} placeholder="悬念、情感、追更" /></label>
            </div>
            <div className="flex gap-2">
              <button className="mui-btn mui-btn-primary" disabled={busy} onClick={() => void submitOutro()}><Plus size={14} /> {outroEditing ? "保存修改" : "添加片尾"}</button>
              {outroEditing && <button className="mui-btn" onClick={() => { setOutroEditing(null); setOutroForm({ name: "", contentText: "", assetPath: "", assetKind: "text", tags: "" }); }}><X size={14} /> 取消</button>}
            </div>
          </div>
          <div className="border-t p-4 space-y-2" style={{ borderColor: "var(--color-border)" }}>
            <div className="text-xs font-semibold">可用片尾（{outros.length}）</div>
            {outros.length === 0 ? <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>还没有片尾，请先添加。</div> : outros.map((item) => (
              <div key={item.id} className="flex items-center gap-3 rounded-lg p-3" style={{ background: "var(--color-surface-raised)" }}>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{item.name} <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>v{item.version}</span></div>
                  <div className="text-xs truncate" style={{ color: "var(--color-text-muted)" }}>{item.content_text || item.asset_path}</div>
                </div>
                <button className="mui-btn" onClick={() => editOutro(item)}>编辑</button>
                <button className="mui-btn" onClick={() => void disableOutro(item)}><Trash2 size={13} /> 停用</button>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}

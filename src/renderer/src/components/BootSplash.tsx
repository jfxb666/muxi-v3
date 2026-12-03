import { useEffect, useState } from "react";

/** 品牌启动动画：入场、短暂停留、加载完成后平滑淡出。不显示伪造的进度百分比。 */
const MIN_VISIBLE_MS = 900;
const EXIT_MS = 420;

function documentReady(): Promise<void> {
  if (document.readyState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    window.addEventListener("load", () => resolve(), { once: true });
  });
}

export function BootSplash() {
  const [phase, setPhase] = useState<"enter" | "exit" | "done">("enter");

  useEffect(() => {
    let alive = true;
    const started = Date.now();
    void documentReady().then(() => {
      const remaining = Math.max(0, MIN_VISIBLE_MS - (Date.now() - started));
      window.setTimeout(() => {
        if (!alive) return;
        setPhase("exit");
        window.setTimeout(() => { if (alive) setPhase("done"); }, EXIT_MS);
      }, remaining);
    });
    return () => { alive = false; };
  }, []);

  if (phase === "done") return null;

  return (
    <div
      className={`mui-boot ${phase === "exit" ? "mui-boot--exit" : ""}`}
      data-testid="boot-splash"
      aria-hidden="true"
    >
      <div className="mui-boot__aura" />
      <div className="mui-boot__mark">
        <span className="mui-boot__glyph">M</span>
        <span className="mui-boot__ring" />
      </div>
      <div className="mui-boot__wordmark">MUXI</div>
      <div className="mui-boot__tagline">本地优先的短剧生产工作台</div>
      <div className="mui-boot__line"><span /></div>
    </div>
  );
}

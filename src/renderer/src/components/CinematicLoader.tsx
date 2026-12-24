import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import muxiAppIcon from "../assets/muxi-app-icon.png";

/**
 * 电影级光学棱镜动效徽章（纯矢量 + GPU 合成，60fps 适配浅色/深色/星海三主题）：
 * 双层反向旋转光学环 + 折射流光棱镜 + 呼吸声波光晕 + MUXI 品牌晶核。
 */
export function MuxiPrismOrb({ size = 88 }: { size?: number }) {
  return (
    <div
      className="relative flex items-center justify-center shrink-0 select-none"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* Ambient iridescent glow */}
      <div
        className="absolute inset-0 rounded-full muxi-glow-breath"
        style={{
          background:
            "radial-gradient(circle, rgba(99,102,241,0.34) 0%, rgba(168,85,247,0.20) 48%, rgba(251,191,36,0.08) 72%, transparent 100%)",
          filter: "blur(10px)",
        }}
      />

      {/* Outer orbital ring */}
      <svg
        viewBox="0 0 120 120"
        className="absolute inset-0 w-full h-full muxi-orbit-spin"
      >
        <defs>
          <linearGradient id="muxiRingGradA" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.95" />
            <stop offset="50%" stopColor="#8B5CF6" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.25" />
          </linearGradient>
        </defs>
        <circle
          cx="60"
          cy="60"
          r="54"
          fill="none"
          stroke="url(#muxiRingGradA)"
          strokeWidth="1.6"
          strokeDasharray="68 24 18 22"
          strokeLinecap="round"
        />
        <circle cx="60" cy="6" r="3" fill="#38BDF8" />
        <circle cx="110" cy="76" r="2.2" fill="#F59E0B" />
      </svg>

      {/* Inner counter-rotating prism aperture */}
      <svg
        viewBox="0 0 120 120"
        className="absolute inset-0 w-full h-full muxi-orbit-reverse"
      >
        <defs>
          <linearGradient id="muxiRingGradB" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#EC4899" stopOpacity="0.8" />
            <stop offset="55%" stopColor="#6366F1" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <polygon
          points="60,18 96,39 96,81 60,102 24,81 24,39"
          fill="none"
          stroke="url(#muxiRingGradB)"
          strokeWidth="1.2"
          strokeDasharray="14 8"
        />
      </svg>

      {/* Floating glassmorphic core */}
      <div
        className="relative z-10 rounded-[26%] p-[3px] muxi-prism-float"
        style={{
          width: Math.round(size * 0.56),
          height: Math.round(size * 0.56),
          background:
            "linear-gradient(135deg, rgba(255,255,255,0.65) 0%, rgba(139,92,246,0.45) 55%, rgba(245,158,11,0.45) 100%)",
          boxShadow:
            "0 10px 28px -6px rgba(99, 102, 241, 0.45), inset 0 1px 1px rgba(255,255,255,0.7)",
        }}
      >
        <img
          src={muxiAppIcon}
          alt="MUXI"
          className="w-full h-full rounded-[22%] object-cover"
          draggable={false}
        />
      </div>
    </div>
  );
}

/**
 * 迷你电影音轨波形动画条（用于加载 HUD 底部情绪律动）。
 */
export function CinemaWaveBars({ count = 16 }: { count?: number }) {
  return (
    <div className="flex items-end justify-center gap-[3px] h-5" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full muxi-wave-bar"
          style={{
            background:
              i % 3 === 0
                ? "var(--ios-blue)"
                : i % 3 === 1
                ? "var(--ios-purple)"
                : "var(--ios-cyan)",
            animationDelay: `${(i * 95) % 850}ms`,
            height: `${35 + ((i * 29) % 60)}%`,
          }}
        />
      ))}
    </div>
  );
}

/**
 * 应用启动映画级加载过渡幕（环境探测就绪后自动丝滑淡出，绝不阻塞交互与自动化测试）。
 */
export function MuxiSplashScreen({ ready }: { ready: boolean }) {
  const [phase, setPhase] = useState<"visible" | "fading" | "gone">("visible");

  useEffect(() => {
    if (!ready) return;
    const t1 = window.setTimeout(() => setPhase("fading"), 420);
    const t2 = window.setTimeout(() => setPhase("gone"), 820);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [ready]);

  if (phase === "gone") return null;

  return (
    <div
      className={`fixed inset-0 z-[70] flex flex-col items-center justify-center transition-all duration-400 ${
        phase === "fading" ? "opacity-0 scale-[1.02] pointer-events-none" : "opacity-100 scale-100"
      }`}
      style={{
        background:
          "radial-gradient(640px 420px at 20% 20%, var(--ios-bg-glow-1), transparent 70%), radial-gradient(600px 420px at 80% 80%, var(--ios-bg-glow-2), transparent 70%), var(--ios-bg)",
        backdropFilter: "blur(24px)",
      }}
      data-testid="muxi-splash"
    >
      <div className="flex flex-col items-center gap-5 px-8 text-center">
        <MuxiPrismOrb size={108} />
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] font-semibold"
            style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
          >
            <Sparkles size={11} />
            <span>MUXI AI 导演工作台</span>
          </div>
          <h1 className="text-[22px] font-bold tracking-tight">
            短剧快剪 · 多源爆款混剪
          </h1>
          <p className="text-[12px]" style={{ color: "var(--ios-label-3)" }}>
            {ready ? "内置媒体引擎与本地模型注册表就绪" : "正在唤醒本地 FFmpeg、Whisper 与 AI 导演引擎…"}
          </p>
        </div>

        <div className="w-52 space-y-2">
          <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: "var(--ios-inset)" }}>
            <div
              className="h-full rounded-full ios-progress-bar transition-all duration-500"
              style={{ width: ready ? "100%" : "68%" }}
            />
          </div>
          <CinemaWaveBars count={14} />
        </div>
      </div>
    </div>
  );
}

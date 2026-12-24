import { AlertTriangle, Copy, RefreshCw } from "lucide-react";
import React from "react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack: string;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      message: "",
      stack: "",
      copied: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      message: error?.message || "界面渲染出现未预期异常",
      stack: error?.stack || "",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Preserve stack trace for copy button & console diagnosis without leaking secrets
    this.setState({
      stack: `${error?.stack ?? ""}\n${info?.componentStack ?? ""}`.trim().slice(0, 2400),
    });
  }

  private handleReload = (): void => {
    this.setState({ hasError: false, message: "", stack: "", copied: false });
    try {
      window.location.reload();
    } catch {
      // ignore
    }
  };

  private handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(
        `[MUXI ErrorBoundary]\n${this.state.message}\n\n${this.state.stack}`,
      );
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="ios-window-shell ios-app-canvas h-screen w-screen flex items-center justify-center p-6">
        <div
          className="ios-card max-w-lg w-full p-6 space-y-4 text-center"
          style={{ borderColor: "var(--ios-red-border)" }}
        >
          <div
            className="w-12 h-12 mx-auto rounded-2xl flex items-center justify-center"
            style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
          >
            <AlertTriangle size={24} />
          </div>
          <div className="space-y-1">
            <h1 className="text-[18px] font-bold tracking-tight">界面遇到意外异常，已自动保护现场</h1>
            <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
              您的短剧历史会话、AI 配置与分析缓存已安全保存在本地数据库中，重新加载即可恢复工作。
            </p>
          </div>
          <div
            className="rounded-xl p-3 text-left text-[11px] font-mono max-h-32 overflow-y-auto ios-scroll select-text break-all"
            style={{
              background: "var(--ios-inset)",
              color: "var(--ios-red-text)",
              border: "1px solid var(--ios-separator)",
            }}
          >
            {this.state.message}
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="ios-btn-primary ios-press px-4 py-2 text-[13px] font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw size={14} />
              <span>一键恢复界面</span>
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopy()}
              className="ios-btn-glass ios-press px-3.5 py-2 text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <Copy size={13} />
              <span>{this.state.copied ? "已复制详情" : "复制报错信息"}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

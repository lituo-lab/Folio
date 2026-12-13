import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "渲染时发生未预期错误"
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Folio UI boundary caught:", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="login-screen">
        <div className="login-card">
          <div className="login-title">页面渲染出现异常</div>
          <div className="login-error">{this.state.message}</div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              className="popover-btn ghost"
              onClick={() => this.setState({ hasError: false, message: "" })}
            >
              尝试继续
            </button>
            <button
              type="button"
              className="popover-btn primary"
              onClick={() => window.location.reload()}
            >
              刷新页面
            </button>
          </div>
        </div>
      </div>
    );
  }
}

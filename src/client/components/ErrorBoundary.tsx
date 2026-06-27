import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props { children: ReactNode }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("MindBranch UI crashed", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="fatal-error">
        <div>
          <span>MB</span>
          <h1>页面遇到了问题</h1>
          <p>你的本地数据仍然安全。刷新页面通常可以恢复。</p>
          <details><summary>错误详情</summary><pre>{this.state.error.message}</pre></details>
          <button onClick={() => window.location.reload()}>重新加载</button>
        </div>
      </main>
    );
  }
}

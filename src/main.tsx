import './services/workspaceLifecycleBootstrap';
import { createRoot } from 'react-dom/client';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import App from './App';
import { clearReloadParam, isModuleLoadError, isModuleVersionMismatch, reloadLatest, tryModuleReload } from './services/moduleReload';
import './services/diagnosticsBootstrap';

clearReloadParam();

const style = document.createElement('style');
style.textContent = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body, #root { height: 100%; width: 100%; }
`;
document.head.appendChild(style);

class StartupErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; recovering: boolean }> {
  state = { error: null as Error | null, recovering: false };

  static getDerivedStateFromError(error: Error) {
    return { error, recovering: isModuleLoadError(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.state.recovering) {
      if (tryModuleReload()) return;
      this.setState({ recovering: false });
    }
    console.error('[pneumata] application render failed', error, info.componentStack);
  }

  render() {
    if (this.state.recovering) return <main role="status">正在重新加载…</main>;
    if (this.state.error) {
      return (
        <main style={{ minHeight: '100%', padding: 24, fontFamily: 'system-ui, sans-serif', color: '#333' }}>
          <h1 style={{ fontSize: 20, marginBottom: 12 }}>暂时无法打开页面</h1>
          <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#666' }}>
            {isModuleVersionMismatch(this.state.error.message)
              ? '页面组件版本不一致，请重新加载页面。'
              : isModuleLoadError(this.state.error) ? '请检查网络连接后重试。' : '请重新加载页面后再试。'}
          </p>
          <button type="button" onClick={reloadLatest} style={{ marginTop: 16, padding: '8px 14px' }}>
            重新加载
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

const root = createRoot(document.getElementById('root')!);
root.render(
  <StartupErrorBoundary>
    <App />
  </StartupErrorBoundary>,
);

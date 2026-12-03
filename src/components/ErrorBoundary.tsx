import { Component, type ReactNode } from 'react'

interface Props { children: ReactNode; scope: string }
interface State { failed: boolean }

/** Isolate a view without resetting storage or reloading the whole window.
 * Arbitrary exceptions may contain business data: never log their raw text.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }
  static getDerivedStateFromError(): State { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <section className="recovery-panel" role="alert">
      <h2>{this.props.scope}暂时无法显示</h2>
      <p>已保存的数据不会被重置。可以重试；页面内尚未提交的输入请先确认恢复情况。</p>
      <button type="button" onClick={() => this.setState({ failed: false })}>重试显示</button>
    </section>
  }
}

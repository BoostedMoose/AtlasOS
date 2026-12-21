// Keeps one failing panel from taking the shell down; says what failed instead.
import { Component } from 'react';
import type { ReactNode } from 'react';

export class Guard extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error(`[panel ${this.props.name}]`, error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" style={{ padding: '12px 14px' }}>
        <div>The {this.props.name} panel stopped: <span className="mono">{this.state.error.message}</span></div>
        <div className="acts"><button className="btn sm ghost" onClick={() => this.setState({ error: null })}>Try again</button></div>
      </div>
    );
  }
}

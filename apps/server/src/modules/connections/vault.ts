// What belongs to connections but not into atlas.config.json: the secrets, which definitions the owner confirmed, and
// the tools a service offered last. Kept in the module's data folder, which AtlasOS shows nobody.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FoundTool } from './rules.ts';

interface State {
  /** connection id → fingerprint of the definition the owner entered or confirmed */
  confirmed: Record<string, string>;
  tools: Record<string, FoundTool[]>;
}

export class Vault {
  private dir: string;
  private secrets: Record<string, string>;
  private state: State;

  constructor(dir: string) {
    this.dir = dir;
    this.secrets = { ...this.read<Record<string, string>>('secrets.json') as Record<string, string> };
    this.state = { confirmed: {}, tools: {}, ...this.read<State>('state.json') };
  }

  private read<T>(name: string): Partial<T> {
    const file = join(this.dir, name);
    if (!existsSync(file)) return {};
    try { return JSON.parse(readFileSync(file, 'utf8')) as Partial<T>; } catch {
      try { renameSync(file, `${file}.broken-${Date.now()}`); } catch { /* overwritten on the next save */ }
      return {};
    }
  }

  private write(name: string, content: unknown) {
    const file = join(this.dir, name);
    writeFileSync(`${file}.tmp`, JSON.stringify(content, null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    try { chmodSync(file, 0o600); } catch { /* no POSIX permissions on this file system */ }
  }

  secret(id: string): string | undefined {
    return Object.hasOwn(this.secrets, id) ? this.secrets[id] : undefined;
  }
  setSecret(id: string, secret: string | undefined) {
    if (secret) this.secrets[id] = secret; else delete this.secrets[id];
    this.write('secrets.json', this.secrets);
  }

  confirmed(id: string): string | undefined {
    return this.state.confirmed[id];
  }
  confirm(id: string, print: string) {
    this.state.confirmed[id] = print;
    this.write('state.json', this.state);
  }

  tools(id: string): FoundTool[] {
    return this.state.tools[id] ?? [];
  }
  setTools(id: string, tools: FoundTool[]) {
    if (JSON.stringify(this.tools(id)) === JSON.stringify(tools)) return;
    this.state.tools[id] = tools;
    this.write('state.json', this.state);
  }

  remove(id: string) {
    delete this.secrets[id];
    delete this.state.confirmed[id];
    delete this.state.tools[id];
    this.write('secrets.json', this.secrets);
    this.write('state.json', this.state);
  }
}

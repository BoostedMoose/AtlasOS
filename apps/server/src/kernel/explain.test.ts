import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { CODE, detect } from './config.ts';
import { withChanges } from './changes.ts';
import { explain, hideSecrets, type Setting } from './explain.ts';
import { languageName, languageRules } from './language.ts';

const schema = JSON.parse(readFileSync(join(CODE, 'harness', 'config.schema.json'), 'utf8')) as Setting;
const value = { ...detect(), apps: [{ id: 'x', name: 'X', start: 'run --api-key abc123 --port 5', env: { A: 'zzz' } }], connections: [{ id: 'c', name: 'Mail', enabled: true, url: 'http://hush' }] };

test('all settings at a glance, short enough for one answer, without what is the owner\'s own', () => {
  const all = explain(schema, value, {});
  assert.match(all, /^core \(Settings → Atlas\): .*language = "de"/m);
  assert.match(all, /^agents \(Settings → Agents & chats\): .*filesLanguage = ""/m);
  assert.match(all, /connections \(Settings → Connections, where only the owner changes it\)/);
  assert.ok(all.length <= 4800, `${all.length} characters`);
  assert.doesNotMatch(all, /abc123|zzz|hush/);
});

test('one setting explained: by its name, by its section, by a word', () => {
  const one = explain(schema, value, { core: { language: 'de' } }, 'core.language');
  assert.match(one, /core\.language = "de"\n {2}Language Atlas and the agents write/);
  assert.doesNotMatch(one, /core\.think/);
  assert.match(explain(schema, value, {}, 'core'), /core\.fallback = "claude" \(nobody has changed it\)[\s\S]*one of: "claude", "none"/);
  assert.match(explain(schema, value, {}, 'quiet hours'), /notifications\.quietHours\.from/);
  assert.match(explain(schema, value, {}, 'editor'), /editor = /);
  assert.match(explain(schema, value, {}, 'warp drive'), /No setting is called/);
  const apps = explain(schema, value, {}, 'apps');
  assert.match(apps, /--api-key \(hidden\) --port 5/);
  assert.doesNotMatch(apps, /abc123|zzz/);
  assert.doesNotMatch(explain(schema, value, {}, 'connections'), /hush/);
});

test('passwords in addresses and commands are hidden, limits named tokens are not', () => {
  assert.deepEqual(hideSecrets({ url: 'http://me:pw@host/x', password: 'p', limits: { tokens: 5 }, q: 'http://h/?token=abc&x=1' }), { url: 'http://(hidden)@host/x', password: '(hidden)', limits: { tokens: 5 }, q: 'http://h/?token=(hidden)&x=1' });
});

test('Atlas can only write what a setting can be', () => {
  const set = (section: string, v: Json) => withChanges(schema.properties![section] as never, section, {}, v);
  assert.deepEqual(set('agents', { filesLanguage: 'en' }), { filesLanguage: 'en' });
  assert.throws(() => set('core', { provider: 'gpt' }), /"provider" must be one of "local", "claude"/);
  assert.throws(() => set('core', { think: 'yes' }), /"think" must be true or false/);
  assert.throws(() => set('core', { language: { to: 'en' } }), /"language" must be text/);
  assert.throws(() => set('core', { allow: { 'file.delete': 'always' } }), /must be one of "yes", "ask", "no"/);
  assert.throws(() => set('agents', { limits: { steps: -1 } }), /"steps" must be a number from 0/);
});

test('agents are told both languages', () => {
  assert.equal(languageName('de-AT'), 'German');
  assert.equal(languageName('Estonian'), 'Estonian');
  assert.match(languageRules('de', 'en'), /in German \(say du, never Sie\).*commit messages\) in English\./);
  assert.match(languageRules('en', ''), /in English:.*language the project already uses/);
});

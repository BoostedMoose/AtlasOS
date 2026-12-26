// The index behind the Settings search: one entry per setting, with the words people would use for it.
import type { PageId } from './nav.ts';

export interface Setting {
  name: string;
  page: PageId;
  /** `anchor` of the card that holds it */
  card: string;
  /** synonyms and other words for it, German ones included */
  words: string;
}

const s = (name: string, page: PageId, card: string, words = ''): Setting => ({ name, page, card, words });

export const SETTINGS: Setting[] = [
  s('Setup checklist', 'start', 'start.checklist', 'start here install first steps setup einrichtung'),
  s('Hooks for VS Code and terminal sessions', 'start', 'start.checklist', 'hooks report sessions install vscode'),

  s('Where Atlas runs', 'core', 'core.runs', 'core assistant local model claude provider offline'),
  s('Fallback when the local model is off', 'core', 'core.runs', 'busy wait claude gpu comfyui'),
  s('Claude model for Atlas', 'core', 'core.runs', 'haiku sonnet opus modell'),
  s('Language Atlas answers in', 'core', 'core.answers', 'deutsch english german french sprache'),
  s('Atlas shows its reasoning', 'core', 'core.answers', 'think thinking denken slow'),
  s('Web search for Atlas and chats', 'core', 'core.web', 'internet websearch online duckduckgo searxng suche google browse'),
  s('When Atlas asks first', 'core', 'core.asks', 'core permissions ask confirm start agent app free off abilities tools nachfragen fragen berechtigungen'),
  s('What you hand over to Atlas (permissions)', 'core', 'core.permissions', 'allow rights approve delete actions ask first berechtigungen rechte'),

  s('Claude: program, sign-in and default model', 'models', 'models.claude', 'claude code subscription path login opus sonnet haiku modell'),
  s('Codex: program, sign-in and default model', 'models', 'models.codex', 'openai chatgpt path login modell'),
  s('Local model on the GPU: AtlasOS or another server', 'models', 'models.local', 'llama llama.cpp llama-server ollama url port gpu vram detect cuda install update modell lokal'),
  s('Local model: which model and context size', 'models', 'models.local', 'context tokens window gpu vram modell gguf file datei'),
  s('Local model: sleep while a game or another program needs the GPU', 'models', 'models.local', 'snooze schlafen aufwecken wake free vram comfyui automatic'),
  s('Local model: autostart, arguments', 'models', 'models.local', 'llama-server gguf gpu launch autostart command'),

  s('Follow new agents', 'agents', 'agents.device', 'live view open automatically chat behaviour agenten'),
  s('Show reasoning unfolded', 'agents', 'agents.device', 'thinking collapsed chat agents denken'),
  s('Language of agents and of the files they write', 'agents', 'agents.language', 'deutsch english german comments code commit project sprache dateien kommentare projektsprache systemsprache'),
  s('Limits for each run', 'agents', 'agents.limits', 'maximum steps turns minutes time cost dollars tokens budget pause loop stop grenze kosten laufzeit schritte'),
  s('Go on by itself after the subscription limit', 'agents', 'agents.reset', 'continue resume reset usage claude codex waiting automatisch weitermachen abo'),

  s('Let other services use Atlas', 'connections', 'connections.access', 'api openai compatible gateway llm network connect verbinden dienste home assistant open webui n8n'),
  s('Keys for services', 'connections', 'connections.keys', 'api key token create revoke expire rate limit rights plain local model claude codex schlüssel dienst lokales modell'),
  s('How to connect a program to Atlas', 'connections', 'connections.how', 'api address base url endpoint model name example curl mcp docker openai open webui home assistant'),
  s('What services asked', 'connections', 'connections.talks', 'conversations log history requests of services verlauf'),
  s('Services Atlas can use', 'connections', 'connections.services', 'mcp server tools http request webhook smart home control home assistant connect secret token dienste steuern'),

  s('Charter: what every agent reads', 'rules', 'rules.charter', 'instructions harness regeln'),
  s('Policy: what the server enforces', 'rules', 'rules.policy', 'harness delete move push publish install permissions json regeln'),
  s('Autonomous Loop: what agents may do without asking', 'rules', 'rules.freehand', 'free hand freie hand autonomous allow permissions exceptions push tag delete commit commands models rechte berechtigungen ausnahmen'),
  s('Agents Atlas starts: ask each step or Autonomous Loop', 'rules', 'rules.freehand', 'start dispatch default autonomous loop approve ask steps automatisch starten nachfragen standard'),
  s('Zones per project', 'rules', 'rules.zones', 'read only work on request access protect'),

  s('Folders (places)', 'places', 'places.list', 'place add directory path projects files zone ordner search inside documents'),
  s('Editor command', 'places', 'places.programs', 'vs code vscode open in editor'),
  s('Git program', 'places', 'places.programs', 'repository branch commit path'),

  s('Your apps', 'apps', 'apps.list', 'add start stop command address url port health comfyui gpu'),
  s('Find apps on this computer', 'apps', 'apps.detect', 'detect comfyui ollama'),

  s('Download a local model', 'resources', 'resources.models', 'qwen gguf hugging face get llm modell herunterladen laden'),
  s('Download Wikipedia and other archives', 'resources', 'resources.archives', 'kiwix zim get library herunterladen laden'),
  s('Resources folder, on another drive', 'resources', 'resources.folder', 'path drive space ordner laufwerk ressourcen platz'),
  s('Offline archives and Wikipedia', 'knowledge', 'knowledge.list', 'kiwix zim add wiki lexicon wissen'),
  s('Knowledge status and Kiwix install', 'knowledge', 'knowledge.status', 'kiwix wikipedia check'),
  s('Find archives on this computer', 'knowledge', 'knowledge.detect', 'detect zim wikipedia'),
  s('Kiwix server port', 'knowledge', 'knowledge.tool', 'kiwix-serve wikipedia program'),

  s('Other machines', 'machines', 'machines.others', 'computer network add host ip address rechner'),
  s('Name of this computer', 'machines', 'machines.self', 'machine hostname'),

  s('Password', 'access', 'access.password', 'login sign in security change passwort kennwort'),
  s('Signed-in devices', 'access', 'access.devices', 'sessions sign out logout phone iphone geräte'),
  s('HTTPS', 'access', 'access.connection', 'certificate secure ssl tls phone'),
  s('Port', 'access', 'access.connection', 'address https port server'),
  s('Reachable from other devices', 'access', 'access.connection', 'network lan phone vpn localhost host bind'),
  s('Further names for this server', 'access', 'access.connection', 'allowed hosts hostname domain tailscale vpn'),
  s('Terminal', 'access', 'access.terminal', 'shell console command line powershell bash run commands konsole befehle eingabeaufforderung'),

  s('Notifications (push)', 'notifications', 'notifications.device', 'push iphone phone alert reminder benachrichtigungen'),
  s('Quiet hours', 'notifications', 'notifications.quiet', 'night sleep do not disturb silent hold back push ruhezeit nacht'),
  s('Notify when an agent has finished', 'notifications', 'notifications.finished', 'done ready push minutes run agenten fertig'),

  s('Disk space AtlasOS uses', 'storage', 'storage.usage', 'storage size full clean up delete database pictures free speicher speicherplatz festplatte aufräumen platz löschen'),
  s('How long runs are kept', 'storage', 'storage.keep', 'retention days transcript steps history old sessions aufbewahrung tage verlauf sitzungen'),

  s('Start with the computer', 'advanced', 'advanced.autostart', 'autostart boot startup sign in login windows pc run automatically hochfahren automatisch starten'),
  s('Icon next to the clock (Windows taskbar)', 'advanced', 'advanced.tray', 'tray hidden icons system open browser symbol taskleiste ausgeblendete symbole'),
  s('Restart or stop AtlasOS', 'advanced', 'advanced.restart', 'reboot quit exit shut down close end neustart beenden stoppen ausschalten'),
  s('Settings file (atlas.config.json)', 'advanced', 'advanced.file', 'config json edit by hand datei'),
  s('Modules', 'advanced', 'advanced.modules', 'plugins features loaded failed module'),
];

const split = (text: string) => text.toLowerCase().split(/[^a-z0-9äöüß]+/).filter(Boolean);

/** How well one typed word fits: the start of a word in the name counts most; long input may sit inside a word. */
function fit(typed: string, name: string[], words: string[]) {
  if (name.includes(typed)) return 5;
  if (name.some((w) => w.startsWith(typed))) return 4;
  if (words.includes(typed)) return 3;
  if (words.some((w) => w.startsWith(typed))) return 2;
  if (typed.length >= 4 && (name.some((w) => w.includes(typed)) || words.some((w) => w.includes(typed)))) return 1;
  return 0;
}

/** Settings that fit every typed word, best first. `pageName` lets the page's title count, too. */
export function findSettings(query: string, pageName: (page: PageId) => string = () => ''): Setting[] {
  const typed = split(query);
  if (!typed.length) return [];
  return SETTINGS
    .map((setting, at) => {
      const name = split(setting.name);
      const title = split(pageName(setting.page));
      const words = [...split(setting.words), ...title];
      const fits = typed.map((t) => fit(t, name, words));
      // among equal fits, the setting whose name says little else wins: "port" is Port before "… program and port"
      // … and what sits on the page named like it ("model" → Models) comes before mentions elsewhere
      const named = typed.filter((t) => title.some((w) => w.startsWith(t))).length;
      const score = fits.includes(0) ? 0 : fits.reduce<number>((a, b) => a + b, typed.length / name.length + named);
      return { setting, at, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map((r) => r.setting);
}

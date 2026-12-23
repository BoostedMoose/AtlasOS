// What an agent does with a tool, in the few kinds the map tells apart. Used by the server (agent.tool events) and by
// the browser for events of an older server that do not say it.

export type Verb = 'read' | 'edit' | 'run' | 'search' | 'web' | 'delegate' | 'other';

const VERBS: [RegExp, Verb][] = [
  [/^(multi|notebook)?_?edit|^write|apply_?patch|str_replace|file_?change|create_?file/i, 'edit'],
  [/web|fetch|browser|navigate/i, 'web'],
  [/^(task|agent|spawn)/i, 'delegate'],
  [/grep|glob|search|find|^ls$|list/i, 'search'],
  [/^(notebook)?_?read|view|open|cat$/i, 'read'],
  [/bash|shell|exec|command|run|test|powershell/i, 'run'],
];

export function verbOf(tool: string | undefined): Verb {
  const name = tool ?? '';
  for (const [re, verb] of VERBS) if (re.test(name)) return verb;
  return 'other';
}

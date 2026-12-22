// How common programs are pointed at AtlasOS. Menu names as in their documentation (December 2026).
export interface Target { /** http://192.168.1.10:4780 */ base: string; key: string; model: string }
export interface ClientGuide { id: string; label: string; steps(t: Target): string[]; code?: (t: Target) => string }

export const CLIENTS: ClientGuide[] = [
  {
    id: 'openwebui', label: 'Open WebUI',
    steps: (t) => [
      'Open Settings › Connections in the admin section and press +. Choose “OpenAI-Compatible (Chat Completions)”.',
      `URL: ${t.base}/v1 — API Key: the key.`,
      `Save, then pick the model “${t.model}” in a chat.`,
    ],
  },
  {
    id: 'homeassistant', label: 'Home Assistant',
    steps: (t) => [
      'Add the integration “llama.cpp” under Settings › Devices & services (Home Assistant 2026.8 or newer). It works with every server that speaks the OpenAI chat API.',
      `URL: ${t.base}/v1 — API key: the key.`,
      'Model “core”: choose what it may switch under “AI tools”. Home Assistant runs these tools itself, so this works with “Only talk”, too. The rights of the key are about AtlasOS.',
    ],
  },
  {
    id: 'openai', label: 'Another app with an OpenAI address',
    steps: (t) => [
      `Look for “Base URL”, “API base” or “OpenAI-compatible” and enter ${t.base}/v1.`,
      `API key: the key. Model: ${t.model}.`,
      'If the app cannot change the address of OpenAI, it cannot use AtlasOS.',
    ],
  },
  {
    id: 'curl', label: 'Command line (curl)',
    steps: () => ['On Windows run it in Git Bash.'],
    code: (t) => `curl -N ${t.base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${t.key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${t.model}","stream":true,"messages":[{"role":"user","content":"Hello"}]}'`,
  },
  {
    id: 'mcp', label: 'MCP client (brings its own model)',
    steps: (t) => [
      'The client’s own model then uses the actions the key allows; with “Only talk” it finds none.',
      `Address: ${t.base}/mcp, transport “Streamable HTTP”, with the key as a bearer token.`,
    ],
    code: (t) => JSON.stringify({ mcpServers: { atlasos: { type: 'http', url: `${t.base}/mcp`, headers: { Authorization: `Bearer ${t.key}` } } } }, null, 2),
  },
];

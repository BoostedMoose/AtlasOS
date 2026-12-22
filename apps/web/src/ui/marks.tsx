// The marks the map uses for providers: a circle for Claude, a diamond for Codex, a square for the local model.
export const ProviderMark = ({ provider }: { provider: string }) => (
  <svg className="pmark" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
    {provider === 'codex' ? <path d="M5 1l4 4-4 4-4-4z" fill="currentColor" /> : provider === 'local' ? <rect x="2" y="2" width="6" height="6" fill="currentColor" /> : <circle cx="5" cy="5" r="3" fill="currentColor" />}
  </svg>
);

export const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', local: 'Local model' };

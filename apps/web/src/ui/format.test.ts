import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSecret } from './format.ts';

test('files with keys or passwords are known by their name', () => {
  for (const n of ['.env', '.env.local', 'prod.env', 'id_rsa', 'id_ed25519.pub', 'server.key', 'Passwörter.txt', 'passwort.txt', 'my-secrets.yaml', 'token.json', 'credentials.json', 'vault.kdbx']) assert.ok(isSecret(n), n);
  for (const n of ['README.md', 'tokens.css', 'environment.ts', 'keyboard.ts', 'mcu.kicad_sch', 'foto.jpeg']) assert.ok(!isSecret(n), n);
});

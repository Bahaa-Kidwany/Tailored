import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(FRONTEND_ROOT, relPath), 'utf8');
}

test('Hostinger .htaccess configures SPA fallback and security headers', () => {
  const htaccess = read('public/.htaccess');
  assert.match(htaccess, /RewriteEngine\s+On/);
  assert.match(htaccess, /RewriteCond\s+%\{REQUEST_FILENAME\}\s+!-f/);
  assert.match(htaccess, /RewriteCond\s+%\{REQUEST_FILENAME\}\s+!-d/);
  assert.match(htaccess, /RewriteRule\s+\.\s+\/index\.html\s+\[L\]/);
  assert.match(htaccess, /X-Content-Type-Options/);
  assert.match(htaccess, /X-Frame-Options/);
});

test('frontend .env.example and apiClient.ts wire VITE_API_BASE_URL and stream tickets', () => {
  const envExample = read('.env.example');
  assert.match(envExample, /^VITE_API_BASE_URL=/m);

  const apiClient = read('src/services/apiClient.ts');
  assert.match(apiClient, /VITE_API_BASE_URL/);
  assert.match(apiClient, /export async function requestStreamTicket/);
  assert.match(apiClient, /\/auth\/stream-ticket/);
});

test('frontend never passes raw JWT in ?token= query strings and agent stream uses apiFetchRaw', () => {
  const notificationsApi = read('src/services/notificationsApi.ts');
  assert.doesNotMatch(notificationsApi, /\?token=/);
  assert.match(notificationsApi, /requestStreamTicket/);
  assert.match(notificationsApi, /\?ticket=/);

  const cvFitApi = read('src/services/cvFitApi.ts');
  assert.doesNotMatch(cvFitApi, /\?token=/);

  const agentApi = read('src/services/agentApi.ts');
  assert.match(agentApi, /apiFetchRaw\(`\/agent\/threads\/\$\{threadId\}\/messages:stream`/);
});

test('frontend removes silent auth bypasses and hardcoded OAuth demo credentials', () => {
  const authPage = read('src/pages/AuthPage.tsx');
  assert.doesNotMatch(authPage, /mostafa\.eng@tailored\.atelier/);
  assert.match(authPage, /AuthAPI\.oauthStart/);

  const recovery = read('src/pages/AuthRecoveryPages.tsx');
  assert.match(recovery, /import\.meta\.env\.DEV/);
  assert.doesNotMatch(recovery, /keep flow resilient/);

  const ctx = read('src/context/WorkspaceContext.tsx');
  assert.doesNotMatch(ctx, /mostafa\.eng@tailored\.atelier/);
  assert.match(ctx, /import\.meta\.env\.DEV && res\.dev_otp/);
});

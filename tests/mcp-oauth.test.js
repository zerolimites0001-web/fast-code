import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeMcpServer, getBrowserOpenCommands, openBrowser } from '../src/mcp/oauth.js';
import { EventEmitter } from 'node:events';
import { HttpMcpClient } from '../src/mcp/client.js';

function response(body, status = 200, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

test('Android/Termux OAuth browser launch prefers native URL intents with desktop fallbacks', () => {
  const commands = getBrowserOpenCommands('https://login.example/authorize', 'linux', {
    TERMUX_VERSION: '0.118', PREFIX: '/data/data/com.termux/files/usr',
  });
  assert.deepEqual(commands.slice(0, 2), [
    ['termux-open-url', ['https://login.example/authorize']],
    ['am', ['start', '-a', 'android.intent.action.VIEW', '-d', 'https://login.example/authorize']],
  ]);
  assert.ok(commands.some(([command]) => command === 'xdg-open'));
});

test('OAuth browser launcher falls back after a missing Termux opener and reports real launch failure', async () => {
  const attempted = [];
  const spawnImpl = (command) => {
    attempted.push(command);
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => {
      if (command === 'termux-open-url') child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' }));
      else {
        child.emit('spawn');
        child.emit('close', 0);
      }
    });
    return child;
  };
  const opened = await openBrowser('https://login.example/authorize', {
    platform: 'linux', env: { TERMUX_VERSION: 'test' }, spawnImpl,
  });
  assert.equal(opened, true);
  assert.deepEqual(attempted, ['termux-open-url', 'am']);

  const failed = await openBrowser('https://login.example/authorize', {
    platform: 'linux', env: { TERMUX_VERSION: 'test' },
    spawnImpl: () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit('error', new Error('not installed')));
      return child;
    },
  });
  assert.equal(failed, false);
});

test('HTTP MCP OAuth uses discovery, dynamic registration, PKCE callback and token exchange', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let callbackUrl = '';
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, options);
    requests.push({ url: target, options });
    if (target === 'https://mcp.example/mcp') {
      return response('', 401, { 'WWW-Authenticate': 'Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource"' });
    }
    if (target === 'https://mcp.example/.well-known/oauth-protected-resource') {
      return response({ resource: 'https://mcp.example', authorization_servers: ['https://login.example'] });
    }
    if (target === 'https://login.example/.well-known/oauth-authorization-server') {
      return response({
        issuer: 'https://login.example',
        authorization_endpoint: '/authorize',
        token_endpoint: '/token',
        registration_endpoint: '/register',
      });
    }
    if (target === 'https://login.example/register') return response({ client_id: 'fast-code-test-client' });
    if (target === 'https://login.example/token') return response({ access_token: 'access-test', refresh_token: 'refresh-test', expires_in: 3600, token_type: 'Bearer' });
    throw new Error(`Unexpected URL ${target}`);
  };

  try {
    const login = authorizeMcpServer({ id: 'demo', url: 'https://mcp.example/mcp', type: 'http' }, {
      launchBrowser: false,
      onAuthorizationUrl: (url) => {
        callbackUrl = url;
        const auth = new URL(url);
        const redirect = new URL(auth.searchParams.get('redirect_uri'));
        redirect.searchParams.set('code', 'temporary-code');
        redirect.searchParams.set('state', auth.searchParams.get('state'));
        setImmediate(() => originalFetch(redirect).catch(() => {}));
      },
    });
    const credentials = await login;
    assert.equal(credentials.clientId, 'fast-code-test-client');
    assert.equal(credentials.accessToken, 'access-test');
    assert.equal(credentials.refreshToken, 'refresh-test');
    assert.equal(credentials.authorizationServer, 'https://login.example');
    const auth = new URL(callbackUrl);
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(auth.searchParams.get('code_challenge'));
    const registration = requests.find((request) => request.url.endsWith('/register'));
    assert.deepEqual(JSON.parse(registration.options.body).redirect_uris, [auth.searchParams.get('redirect_uri')]);
    const token = requests.find((request) => request.url.endsWith('/token'));
    assert.match(String(token.options.body), /grant_type=authorization_code/);
    assert.match(String(token.options.body), /code_verifier=/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('HTTP MCP clients refresh expired OAuth credentials after a 401 and persist the update', async () => {
  const originalFetch = globalThis.fetch;
  const seenAuth = [];
  let updates = 0;
  const server = {
    id: 'demo',
    url: 'https://mcp.example/mcp',
    oauth: {
      accessToken: 'expired-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      tokenEndpoint: 'https://login.example/token',
      resource: 'https://mcp.example',
    },
  };
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === 'https://login.example/token') {
      assert.match(String(options.body), /grant_type=refresh_token/);
      return response({ access_token: 'fresh-token', refresh_token: 'rotated-refresh', expires_in: 1200 });
    }
    seenAuth.push(options.headers.Authorization);
    if (options.headers.Authorization === 'Bearer expired-token') return response('Unauthorized', 401);
    return response({ jsonrpc: '2.0', id: 2, result: { tools: [] } });
  };
  try {
    const client = new HttpMcpClient(server, { onOAuthUpdate: async () => { updates++; } });
    const result = await client.rpc('tools/list');
    assert.deepEqual(result.tools, []);
    assert.deepEqual(seenAuth, ['Bearer expired-token', 'Bearer fresh-token']);
    assert.equal(server.oauth.accessToken, 'fresh-token');
    assert.equal(server.oauth.refreshToken, 'rotated-refresh');
    assert.equal(updates, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const OAUTH_TIMEOUT_MS = 180_000;
const FETCH_TIMEOUT_MS = 12_000;

function base64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function makeWellKnown(issuer, name) {
  const url = new URL(issuer);
  url.pathname = `/.well-known/${name}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

function resolveUrl(value, base) {
  return new URL(value, base).toString();
}

async function fetchJson(url, options = {}) {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(url, { ...options, signal });
  const text = await response.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) throw new Error(`OAuth HTTP ${response.status}: ${json.error_description || json.error || text.slice(0, 240)}`);
  return { json, response };
}

async function discoverMetadata(serverConfig) {
  const resourceUrl = new URL(serverConfig.url);
  const challengeResponse = await fetch(serverConfig.url, {
    method: 'GET',
    headers: { Accept: 'application/json, text/event-stream' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }).catch(() => null);
  const challenge = challengeResponse?.headers.get('www-authenticate') || '';
  const challengeMetadata = challenge.match(/resource_metadata="?([^",\s]+)"?/i)?.[1];
  const protectedMetadataUrl = serverConfig.oauth?.resourceMetadata || challengeMetadata ||
    new URL('/.well-known/oauth-protected-resource', resourceUrl.origin).toString();
  const { json: resource } = await fetchJson(protectedMetadataUrl);
  const issuer = serverConfig.oauth?.authorizationServer || resource.authorization_servers?.[0] || resource.issuer || resourceUrl.origin;

  let authorizationServer;
  try {
    ({ json: authorizationServer } = await fetchJson(makeWellKnown(issuer, 'oauth-authorization-server')));
  } catch {
    ({ json: authorizationServer } = await fetchJson(makeWellKnown(issuer, 'openid-configuration')));
  }
  if (!authorizationServer.authorization_endpoint || !authorizationServer.token_endpoint) {
    throw new Error('OAuth server metadata is missing authorization_endpoint or token_endpoint.');
  }
  for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    if (authorizationServer[endpoint]) authorizationServer[endpoint] = resolveUrl(authorizationServer[endpoint], issuer);
  }
  return {
    resource,
    issuer,
    authorizationServer,
    resourceMetadataUrl: protectedMetadataUrl,
  };
}

async function registerClient(registrationEndpoint, redirectUri, serverConfig) {
  const response = await fetchJson(registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'fast-code',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(serverConfig.oauth?.scope ? { scope: serverConfig.oauth.scope } : {}),
    }),
  });
  const client = response.json;
  if (!client.client_id) throw new Error('OAuth client registration response did not contain client_id.');
  return client;
}

export function getBrowserOpenCommands(url, platform = process.platform, env = process.env) {
  const android = Boolean(env.ANDROID_ROOT || env.ANDROID_DATA || env.TERMUX_VERSION || /\/com\.termux\//.test(env.PREFIX || ''));
  const commands = [];
  if (android) {
    commands.push(['termux-open-url', [url]], ['am', ['start', '-a', 'android.intent.action.VIEW', '-d', url]]);
  }
  if (platform === 'darwin') commands.push(['open', [url]]);
  else if (platform === 'win32') commands.push(['cmd', ['/c', 'start', '', url]]);
  else commands.push(['xdg-open', [url]], ['gio', ['open', url]]);
  return commands;
}

async function tryOpenWith(command, args, spawnImpl, detached) {
  return new Promise((resolve) => {
    let child;
    let spawned = false;
    let settled = false;
    let launchTimer;
    const finish = (opened) => {
      if (settled) return;
      settled = true;
      clearTimeout(launchTimer);
      if (opened) child?.unref?.();
      resolve(opened);
    };
    try {
      child = spawnImpl(command, args, { detached, stdio: 'ignore' });
      child.once('error', () => finish(false));
      child.once('spawn', () => {
        spawned = true;
        // Some platform launchers stay alive while the browser starts. A
        // successful spawn that remains alive briefly counts as accepted.
        launchTimer = setTimeout(() => finish(true), 1200);
      });
      child.once('close', (code) => finish(spawned && code === 0));
    } catch {
      finish(false);
    }
  });
}

export async function openBrowser(url, { platform = process.platform, env = process.env, spawnImpl = spawn } = {}) {
  const android = Boolean(env.ANDROID_ROOT || env.ANDROID_DATA || env.TERMUX_VERSION || /\/com\.termux\//.test(env.PREFIX || ''));
  for (const [command, args] of getBrowserOpenCommands(url, platform, env)) {
    if (await tryOpenWith(command, args, spawnImpl, !android)) return true;
  }
  return false;
}

function startCallbackServer(expectedState, signal) {
  let callbackResolve;
  let callbackReject;
  const callback = new Promise((resolve, reject) => {
    callbackResolve = resolve;
    callbackReject = reject;
  });
  const server = createServer((request, response) => {
    const incoming = new URL(request.url, 'http://127.0.0.1');
    if (incoming.pathname !== '/callback') {
      response.writeHead(404).end('Not found');
      return;
    }
    if (incoming.searchParams.get('state') !== expectedState) {
      response.writeHead(400, { 'Content-Type': 'text/plain' }).end('OAuth state did not match. Return to fast-code and try again.');
      callbackReject(new Error('OAuth state validation failed.'));
      return;
    }
    const oauthError = incoming.searchParams.get('error');
    if (oauthError) {
      const description = incoming.searchParams.get('error_description') || oauthError;
      response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h2>Login was not completed. You may close this page.</h2>');
      callbackReject(new Error(`OAuth login failed: ${description}`));
      return;
    }
    const code = incoming.searchParams.get('code');
    if (!code) {
      response.writeHead(400).end('OAuth callback did not contain an authorization code.');
      callbackReject(new Error('OAuth callback did not contain an authorization code.'));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h2>fast-code connected successfully.</h2><p>You can close this tab and return to the terminal.</p>');
    callbackResolve(code);
  });
  const abort = () => callbackReject(signal.reason || new Error('OAuth login cancelled.'));
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  return {
    server,
    callback,
    dispose() { signal?.removeEventListener('abort', abort); },
  };
}

export async function authorizeMcpServer(serverConfig, { signal, onAuthorizationUrl, onBrowserLaunchResult, launchBrowser = true } = {}) {
  if (!serverConfig?.url) throw new Error('OAuth login requires an HTTP MCP server URL.');
  const metadata = await discoverMetadata(serverConfig);
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(48));
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const callback = startCallbackServer(state, signal);
  try {
    await new Promise((resolve, reject) => {
      callback.server.once('error', reject);
      callback.server.listen(0, '127.0.0.1', resolve);
    });
    const address = callback.server.address();
    const redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const serverMetadata = metadata.authorizationServer;
    let client = serverConfig.oauth?.clientId
      ? { client_id: serverConfig.oauth.clientId, client_secret: serverConfig.oauth.clientSecret || '' }
      : null;
    if (!client) {
      if (!serverMetadata.registration_endpoint) {
        throw new Error('This OAuth server does not support dynamic client registration. Add oauth.clientId to the MCP config and retry.');
      }
      client = await registerClient(serverMetadata.registration_endpoint, redirectUri, serverConfig);
    }

    const authorizationUrl = new URL(serverMetadata.authorization_endpoint);
    authorizationUrl.searchParams.set('response_type', 'code');
    authorizationUrl.searchParams.set('client_id', client.client_id);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('code_challenge', challenge);
    authorizationUrl.searchParams.set('code_challenge_method', 'S256');
    authorizationUrl.searchParams.set('state', state);
    const scope = serverConfig.oauth?.scope || metadata.resource.scopes_supported?.join(' ') || '';
    if (scope) authorizationUrl.searchParams.set('scope', scope);
    const resource = metadata.resource.resource || serverConfig.url;
    authorizationUrl.searchParams.set('resource', resource);

    const authorizationUrlText = authorizationUrl.toString();
    onAuthorizationUrl?.(authorizationUrlText);
    if (launchBrowser) {
      const opened = await openBrowser(authorizationUrlText);
      onBrowserLaunchResult?.(opened);
    }
    let timeout;
    const timeoutPromise = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        callback.server.close();
        reject(new Error('OAuth login timed out after 3 minutes.'));
      }, OAUTH_TIMEOUT_MS);
      timeout.unref();
    });
    let code;
    try {
      code = await Promise.race([callback.callback, timeoutPromise]);
    } finally {
      clearTimeout(timeout);
    }

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
      resource,
    });
    if (client.client_secret) body.set('client_secret', client.client_secret);
    const { json: token } = await fetchJson(serverMetadata.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
    });
    if (!token.access_token) throw new Error('OAuth token response did not contain access_token.');
    return {
      clientId: client.client_id,
      ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      tokenType: token.token_type || 'Bearer',
      expiresAt: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
      scope: token.scope || scope,
      resource,
      resourceMetadataUrl: metadata.resourceMetadataUrl,
      authorizationServer: metadata.issuer,
      tokenEndpoint: serverMetadata.token_endpoint,
    };
  } finally {
    callback.dispose();
    await new Promise((resolve) => callback.server.close(() => resolve()));
  }
}

export async function refreshMcpOAuthToken(oauth) {
  if (!oauth?.refreshToken || !oauth.tokenEndpoint || !oauth.clientId) throw new Error('MCP OAuth refresh is not configured.');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: oauth.refreshToken,
    client_id: oauth.clientId,
    ...(oauth.resource ? { resource: oauth.resource } : {}),
  });
  if (oauth.clientSecret) body.set('client_secret', oauth.clientSecret);
  const { json: token } = await fetchJson(oauth.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  if (!token.access_token) throw new Error('OAuth refresh response did not contain access_token.');
  return {
    ...oauth,
    accessToken: token.access_token,
    ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    tokenType: token.token_type || oauth.tokenType || 'Bearer',
    expiresAt: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
    scope: token.scope || oauth.scope,
  };
}

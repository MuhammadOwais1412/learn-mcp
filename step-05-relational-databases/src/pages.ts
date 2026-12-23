import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";

/**
 * The two HTML pages the OAuth flow sends the browser to:
 *
 * - /sign-in: where Better Auth sends a user who is not signed in yet.
 * - /consent: where it sends a signed-in user to approve an app.
 *
 * Better Auth signs the original OAuth request and puts it in the page URL.
 * The pages send that signed query back with the user's choice, and Better
 * Auth checks the signature before it acts on it.
 */

const STYLES = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
    background: Canvas;
    color: CanvasText;
  }
  main {
    width: 100%;
    max-width: 420px;
    padding: 28px;
    border: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
    border-radius: 12px;
  }
  h1 { margin: 0 0 4px; font-size: 1.35rem; }
  p { margin: 12px 0; }
  .muted { opacity: 0.75; font-size: 0.9rem; }
  ul { margin: 12px 0; padding-left: 20px; }
  .actions { display: flex; gap: 12px; margin-top: 20px; }
  button {
    font: inherit;
    padding: 10px 16px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  button.primary {
    background: #1f6feb;
    border-color: #1f6feb;
    color: #fff;
    font-weight: 600;
  }
  button:disabled { opacity: 0.6; cursor: default; }
  .error { color: #c62828; font-size: 0.9rem; min-height: 1.4em; margin: 8px 0 0; }
`;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// JSON that is safe to place inside a <script> element.
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // These pages hold no secrets and must never be cached.
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
  });
}

function page(title: string, body: string, script = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
<main>
${body}
</main>
${script ? `<script>${script}</script>` : ""}
</body>
</html>`;
}

function errorPage(title: string, message: string): Response {
  return htmlResponse(
    page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`),
    400
  );
}

function signedOAuthQuery(requestUrl: URL): string | undefined {
  const query = requestUrl.search.replace(/^\?/, "");
  if (!query) return undefined;
  return new URLSearchParams(query).has("sig") ? query : undefined;
}

export async function handleSignInPage(auth: Auth, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const oauthQuery = signedOAuthQuery(url);
  const session = await auth.api.getSession({ headers: request.headers });

  const body = `
<h1>Stockroom MCP</h1>
<p class="muted">Sign in to connect your apps to your Stockroom server.</p>
${
  session
    ? `<p>You are signed in as <strong>${escapeHtml(session.user.name || session.user.email)}</strong> (${escapeHtml(session.user.email)}).</p>`
    : ""
}
<p class="error" id="error" role="alert"></p>
<div class="actions">
  <button class="primary" id="signin" type="button">Continue with GitHub</button>
  ${session ? `<button id="signout" type="button">Sign out</button>` : ""}
</div>`;

  const script = `
const oauthQuery = ${scriptJson(oauthQuery ?? null)};
const errorBox = document.getElementById("error");
function showError(message) {
  errorBox.textContent = message;
}
const signInButton = document.getElementById("signin");
signInButton.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  showError("");
  try {
    const payload = { provider: "github", callbackURL: "/sign-in", disableRedirect: true };
    if (oauthQuery) payload.oauth_query = oauthQuery;
    const response = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (response.ok && data.url) {
      window.location.href = data.url;
      return;
    }
    showError(data.message || data.error || "Sign-in failed. Please try again.");
  } catch {
    showError("Sign-in failed. Please try again.");
  }
  button.disabled = false;
});
const signOutButton = document.getElementById("signout");
if (signOutButton) {
  signOutButton.addEventListener("click", async () => {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    window.location.href = "/sign-in";
  });
}`;

  return htmlResponse(page("Sign in | Stockroom MCP", body, script));
}

function describeRedirect(redirectUri: string): string {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.host;
    }
  } catch {
    // Fall through to showing the raw value.
  }
  return redirectUri;
}

function hostOfHttpsUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

export async function handleConsentPage(auth: Auth, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const oauthQuery = signedOAuthQuery(url);

  const secret = (await auth.$context).secret;
  if (!oauthQuery || !(await verifyOAuthQueryParams(oauthQuery, secret))) {
    return errorPage(
      "This sign-in request is not valid",
      "The link is invalid or has expired. Go back to your app and connect again."
    );
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return Response.redirect(new URL(`/sign-in?${oauthQuery}`, url.origin).toString(), 302);
  }

  const clientId = url.searchParams.get("client_id");
  if (!clientId) {
    return errorPage("Missing app", "The request does not name an app.");
  }

  let client: Awaited<ReturnType<Auth["api"]["getOAuthClientPublic"]>>;
  try {
    client = await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers,
    });
  } catch {
    return errorPage("Unknown app", "This app is not registered with this server.");
  }

  const clientName = client.client_name || client.client_id;
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const clientHost = hostOfHttpsUrl(client.client_id);

  const body = `
<h1>Authorize ${escapeHtml(clientName)}</h1>
<p class="muted">Signed in as ${escapeHtml(session.user.email)}</p>
<p><strong>${escapeHtml(clientName)}</strong> wants to use your Stockroom server.</p>
<ul>
  ${
    redirectUri
      ? `<li>It will send you back to <strong>${escapeHtml(describeRedirect(redirectUri))}</strong>.</li>`
      : ""
  }
  ${
    clientHost
      ? `<li>The app is identified by <strong>${escapeHtml(clientHost)}</strong>.</li>`
      : ""
  }
  <li>It is asking for: ${scopes.length > 0 ? escapeHtml(scopes.join(", ")) : "basic access"}.</li>
</ul>
<p class="error" id="error" role="alert"></p>
<div class="actions">
  <button class="primary" id="allow" type="button">Allow</button>
  <button id="deny" type="button">Deny</button>
</div>`;

  const script = `
const oauthQuery = ${scriptJson(oauthQuery)};
const errorBox = document.getElementById("error");
function showError(message) {
  errorBox.textContent = message;
}
async function decide(accept, button) {
  const buttons = [document.getElementById("allow"), document.getElementById("deny")];
  buttons.forEach((b) => { b.disabled = true; });
  showError("");
  try {
    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accept, oauth_query: oauthQuery }),
    });
    const data = await response.json();
    if (response.ok && data.url) {
      window.location.href = data.url;
      return;
    }
    showError(data.message || data.error || "Something went wrong. Please try again.");
  } catch {
    showError("Something went wrong. Please try again.");
  }
  buttons.forEach((b) => { b.disabled = false; });
  button.focus();
}
document.getElementById("allow").addEventListener("click", (event) => decide(true, event.currentTarget));
document.getElementById("deny").addEventListener("click", (event) => decide(false, event.currentTarget));`;

  return htmlResponse(page(`Authorize ${clientName} | Stockroom MCP`, body, script));
}

/**
 * Content script injected ONLY on https://discord.com/*
 * Strictly enforces the zero-server policy: Discord session auth is read on-demand
 * inside Firefox and returned ONLY to the local extension popup in memory.
 */

export {};

interface ContentRuntimeApi {
  onMessage?: {
    addListener: (
      cb: (
        message: { type?: string },
        sender: unknown,
        sendResponse: (res: unknown) => void,
      ) => boolean | void,
    ) => void;
  };
}

function getRuntime(): ContentRuntimeApi | undefined {
  const g = globalThis as unknown as {
    browser?: { runtime?: ContentRuntimeApi };
    chrome?: { runtime?: ContentRuntimeApi };
  };
  return g.browser?.runtime ?? g.chrome?.runtime;
}

function readDiscordTokenFromLocalTab(): string | null {
  try {
    // Standard Discrub-style iframe localStorage read when Discord masks window.localStorage
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    const storage = iframe.contentWindow?.localStorage;
    const raw = storage?.getItem('token') ?? null;
    iframe.remove();
    if (!raw) return null;
    return raw.replace(/^"+|"+$/g, '').trim() || null;
  } catch {
    try {
      const raw = window.localStorage.getItem('token');
      return raw ? raw.replace(/^"+|"+$/g, '').trim() || null : null;
    } catch {
      return null;
    }
  }
}

const runtime = getRuntime();
runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'ADSTRATICA_GET_DISCORD_AUTH') {
    const token = readDiscordTokenFromLocalTab();
    sendResponse({
      ok: Boolean(token),
      token,
      url: window.location.href,
    });
    return true;
  }
  return false;
});

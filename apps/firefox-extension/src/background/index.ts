/**
 * Firefox MV3 background script for Adstratica Discord Bridge.
 * Relays on-demand local Discord tab queries to the popup; never logs or persists Discord auth.
 */

export {};

interface TabsApi {
  query: (queryInfo: { url?: string | string[]; active?: boolean }) => Promise<Array<{ id?: number; url?: string }>>;
  sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
}

interface BackgroundRuntimeApi {
  onMessage?: {
    addListener: (
      cb: (message: { type?: string }) => Promise<unknown> | void,
    ) => void;
  };
}

function getWebExt(): { runtime?: BackgroundRuntimeApi; tabs?: TabsApi } {
  const g = globalThis as unknown as {
    browser?: { runtime?: BackgroundRuntimeApi; tabs?: TabsApi };
    chrome?: { runtime?: BackgroundRuntimeApi; tabs?: TabsApi };
  };
  return g.browser ?? g.chrome ?? {};
}

const ext = getWebExt();

ext.runtime?.onMessage?.addListener((message) => {
  if (message?.type === 'ADSTRATICA_REQUEST_LOCAL_DISCORD_SESSION' && ext.tabs) {
    return (async () => {
      const tabs = await ext.tabs!.query({ url: ['https://discord.com/*'] });
      const active = tabs[0];
      if (!active?.id) {
        return { ok: false, error: 'Open https://discord.com in a Firefox tab first.' };
      }
      try {
        return await ext.tabs!.sendMessage(active.id, { type: 'ADSTRATICA_GET_DISCORD_AUTH' });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to reach Discord tab content script',
        };
      }
    })();
  }
  return undefined;
});

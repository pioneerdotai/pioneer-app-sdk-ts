import { failure, PioneerError } from "../error.js";
import { createProfiles, type AppProfiles } from "./profiles.js";
export type {
  AppProfile, AppProfiles, ProfileIdentity, ResolveProfilesOptions, ResolvedProfiles,
} from "./profiles.js";
export { PioneerError } from "../error.js";

import { decodeTheme, type Theme } from "./theme.js";
export { THEME_COLOR_KEYS, THEME_CONFIG_COLOR_KEYS } from "./theme.js";
export type {
  Theme, ThemeMode, ThemeValue, ThemeObject, ThemeColorName, ThemeColors,
  ThemeConfig, ThemeConfigColors, ThemeConfigColorName, ThemeToken,
} from "./theme.js";

export interface ConnectAppOptions {
  /** Exact grant root, absolute or relative to document URL; must end in /. */
  baseUrl?: string;
}
/** Fullscreen fills Pioneer's application area, not the operating system screen. */
export type AppPlacement = "fullscreen" | "bottom" | "right";
export type AppContextValue =
  | null | boolean | number | string
  | readonly AppContextValue[]
  | { readonly [key: string]: AppContextValue };

export interface OpenFloatingThreadOptions {
  /** Open this accessible thread in the installed view's workspace. Omit for the thread picker. */
  threadId?: string;
  /** Snapshot attached to the next successful send from the opened window. */
  context?: {
    label: string;
    data: { readonly [key: string]: AppContextValue };
  };
}

type AcknowledgedViewRequest =
  | { type: "pioneer.view.setPlacement"; placement: AppPlacement }
  | { type: "pioneer.view.openFloatingThread"; options: OpenFloatingThreadOptions };

export interface AppClient {
  readonly profiles: AppProfiles;
  readonly locale: {
    readonly lang: {
      readonly current: string | null;
      /** Delivers the current language synchronously if known, then future changes. */
      subscribe(listener: (lang: string) => void): () => void;
    };
  };
  readonly view: {
    /** Moves this open view without navigating or restarting the application. */
    setPlacement(placement: AppPlacement): Promise<void>;
    /** Opens a floating chat with this installed app as the source attachment. */
    openFloatingThread(options?: OpenFloatingThreadOptions): Promise<void>;
    /** Requests closing this application view. No acknowledgement. */
    close(): void;
  };
  readonly theme: {
    readonly current: Readonly<Theme> | null;
    /** Delivers current synchronously if known, then future updates. */
    subscribe(listener: (theme: Readonly<Theme>) => void): () => void;
  };
  url(path: string): string;
  webSocketUrl(path: string): string;
  dispose(): void;
}

/** Resolves immediately: Pioneer has no theme handshake or readiness event. */
export async function connectApp(options: ConnectAppOptions = {}): Promise<AppClient> {
  if (typeof window === "undefined") throw failure("sdk.browser_required");
  const page = new URL(window.location.href);
  const nativeBase = (window as Window & { __pioneerAppBaseUrl?: unknown }).__pioneerAppBaseUrl;
  const devBase = window.parent === window && typeof nativeBase === "string" ? nativeBase : undefined;
  const configured = options.baseUrl ?? devBase ?? document.querySelector("base[href]")?.getAttribute("href");
  if (!configured) throw failure("sdk.base_url_required");
  let root: URL;
  try { root = new URL(configured, page); }
  catch { throw failure("sdk.invalid_url"); }
  if (!["http:", "https:"].includes(root.protocol) ||
      root.username || root.password || root.search || root.hash || !root.pathname.endsWith("/")) {
    throw failure("sdk.invalid_url");
  }
  if (root.origin !== page.origin) {
    const loopback = (url: URL) => url.hostname === "localhost" || url.hostname === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
    if (options.baseUrl !== undefined || configured !== devBase || page.protocol !== "http:" ||
        !loopback(page) || !loopback(root) ||
        !/\/storage\/app-views\/[A-Za-z0-9_-]{43}\/$/.test(root.pathname)) {
      throw failure("sdk.invalid_url");
    }
  }
  let disposed = false;
  const lifetime = new AbortController();
  let current: Readonly<Theme> | null = null;
  const listeners = new Set<(theme: Readonly<Theme>) => void>();
  let language: string | null = null;
  const languageListeners = new Set<(lang: string) => void>();
  const pending = new Map<string, {
    expectedPlacement: AppPlacement | undefined;
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  // Available even in opaque sandbox origins (no secure-context requirement).
  const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const postViewRequest = (message: { id: string } &
    (AcknowledgedViewRequest | { type: "pioneer.view.close" })) => {
    const direct = window.parent === window;
    window.parent.postMessage(message, direct ? window.location.origin : "*");
  };
  const requestView = (request: AcknowledgedViewRequest): Promise<void> => {
    if (disposed) return Promise.reject(failure("sdk.closed"));
    if (pending.size >= 16) return Promise.reject(failure("sdk.view_overloaded"));
    const id = requestId();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(failure("sdk.view_timeout"));
      }, 5000);
      const expectedPlacement = request.type === "pioneer.view.setPlacement" ? request.placement : undefined;
      pending.set(id, { expectedPlacement, resolve, reject, timer });
      try {
        postViewRequest({ ...request, id });
      } catch {
        pending.delete(id);
        clearTimeout(timer);
        reject(failure("sdk.view_unavailable"));
      }
    });
  };
  const receive = (event: MessageEvent) => {
    if (disposed) return;
    if (window.parent === window) {
      if (event.source !== window || event.origin !== window.location.origin) return;
    } else if (event.source !== window.parent) return;
    // Embedded origin may be opaque; direct dev views use self + exact origin.
    // A theme message never authenticates a user or a backend request.
    const data = event.data;
    if (data?.type === "pioneer.view.result" && typeof data.id === "string") {
      const call = pending.get(data.id);
      if (!call) return;
      const isPlacement = call.expectedPlacement !== undefined;
      if (isPlacement) {
        if (data.placement !== call.expectedPlacement) return;
      } else if (data.command !== "openFloatingThread" || typeof data.ok !== "boolean") {
        return;
      }
      pending.delete(data.id);
      clearTimeout(call.timer);
      if (!isPlacement && data.ok === false) {
        const hostErrors = [
          "host.invalid_context", "host.app_view_unavailable", "host.thread_unavailable",
          "host.floating_thread_unavailable",
        ];
        const code = hostErrors.includes(data.error) ? data.error : "host.operation_failed";
        call.reject(new PioneerError(code, `Pioneer could not open the floating chat (${code}).`, "host"));
      } else {
        call.resolve();
      }
      return;
    }
    if (data?.type === "pioneer.locale") {
      const lang: unknown = data.locale?.lang;
      if (typeof lang !== "string" || lang.length > 128 ||
          !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(lang) || lang === language) return;
      language = lang;
      for (const listener of [...languageListeners]) {
        if (disposed) break;
        if (!languageListeners.has(listener)) continue;
        try { listener(lang); } catch { /* One consumer cannot block others. */ }
      }
      return;
    }
    if (!data || data.type !== "pioneer.theme") return;
    const theme = decodeTheme(data.theme);
    if (!theme) return;
    current = theme;
    for (const listener of [...listeners]) {
      if (disposed) break;
      if (!listeners.has(listener)) continue;
      try { listener(current); } catch { /* One consumer cannot block others. */ }
    }
  };
  window.addEventListener("message", receive);
  const url = (path: string) => {
    if (disposed) throw failure("sdk.closed");
    // Reject encoded separators/dots too, including nested encoding: proxies
    // disagree about decoding order. Query contents are left intact.
    if (typeof path !== "string" || /[\u0000-\u0020\\]/.test(path) || path.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(path)) throw failure("sdk.invalid_url");
    const pathname = path.split(/[?#]/, 1)[0];
    if (/%(?:2e|2f|5c|25)/i.test(pathname) || pathname.split("/").some(part => part === "." || part === "..")) throw failure("sdk.invalid_url");
    const target = new URL(path.replace(/^\//, ""), root);
    if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname)) throw failure("sdk.invalid_url");
    return target.href;
  };
  return Object.freeze({
    profiles: createProfiles(url, lifetime.signal),
    locale: Object.freeze({
      lang: Object.freeze({
        get current() { return language; },
        subscribe(listener: (lang: string) => void) {
          if (disposed) throw failure("sdk.closed");
          languageListeners.add(listener);
          if (language !== null) {
            try { listener(language); } catch { /* Match update delivery isolation. */ }
          }
          return () => { languageListeners.delete(listener); };
        },
      }),
    }),
    view: Object.freeze({
      setPlacement(placement: AppPlacement): Promise<void> {
        if (disposed) return Promise.reject(failure("sdk.closed"));
        if (!["fullscreen", "bottom", "right"].includes(placement)) return Promise.reject(failure("sdk.invalid_placement"));
        return requestView({ type: "pioneer.view.setPlacement", placement });
      },
      openFloatingThread(options: OpenFloatingThreadOptions = {}): Promise<void> {
        return requestView({ type: "pioneer.view.openFloatingThread", options });
      },
      close(): void {
        if (disposed) throw failure("sdk.closed");
        try { postViewRequest({ type: "pioneer.view.close", id: requestId() }); }
        catch { throw failure("sdk.view_unavailable"); }
      },
    }),
    theme: Object.freeze({
      get current() { return current; },
      subscribe(listener: (theme: Readonly<Theme>) => void) {
        if (disposed) throw failure("sdk.closed");
        listeners.add(listener);
        if (current) {
          try { listener(current); } catch { /* Match update delivery isolation. */ }
        }
        return () => { listeners.delete(listener); };
      },
    }),
    url,
    webSocketUrl(path: string) {
      const target = new URL(url(path));
      target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
      return target.href;
    },
    dispose() {
      disposed = true;
      lifetime.abort();
      listeners.clear();
      languageListeners.clear();
      window.removeEventListener("message", receive);
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.reject(failure("sdk.closed"));
      }
      pending.clear();
    },
  });
}

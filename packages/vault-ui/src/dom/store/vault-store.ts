import { i18n, translateServerError } from "@paintwarden/i18n/runtime";
// Zustand contains credentials, actions and screen state only. Apollo owns server data.
import { createStore } from "zustand/vanilla";

import type { Api, AuthHeaders, AuthStatus, Notify, Tab, Toast } from "../types";
import { readJson } from "../utils/auth-hooks";
import { PublicError, publicErrorMessage } from "../utils/public-error";

export type MiniatureFilter = "ALL" | "OWNED" | "WISHLIST";
export type PaintFilter = "ALL" | "OWNED" | "WISHLIST" | "UNTRACKED";
export type VaultStore = {
  auth: AuthStatus | null;
  authLoading: boolean;
  authError: string;
  // A transport refresh signal, never a cache of server rows.
  refreshGeneration: number;
  // Sign-in token for servers that require sign-in. Kept in memory only.
  token: string;
  authGeneration: number;
  setToken(token: string): void;
  authHeaders: AuthHeaders;

  // Rechecks credentials and invalidates mounted Apollo projections.
  refresh(): Promise<void>;
  // Checks sign-in status; Apollo independently checks its revision cursor.
  checkServer(): Promise<void>;
  // REST is reserved for source management, authentication and binary operations.
  api: Api;

  toasts: Toast[];
  notify: Notify;
  dismissToast(id: number): void;

  tab: Tab;
  go(tab: Tab): void;
  // The miniature open in the project drawer.
  selectedId: string | null;
  openMini(id: string): void;
  closeMini(): void;
  miniatureFilter: MiniatureFilter;
  setMiniatureFilter(filter: MiniatureFilter): void;
  paintFilter: PaintFilter;
  setPaintFilter(filter: PaintFilter): void;
  paintSearch: string;
  setPaintSearch(search: string): void;
  // The Plugins dialog, which any page can open, for example from an empty catalog.
  pluginsOpen: boolean;
  openPlugins(): void;
  closePlugins(): void;
};

export function createVaultStore(overrides: Partial<VaultStore> = {}) {
  return createStore<VaultStore>()((set, get) => {
    let checking: Promise<void> | null = null;
    const checkAccess = () => {
      const generation = get().authGeneration;
      checking ??= (async () => {
        const headers = get().authHeaders();
        try {
          const auth = await readJson<AuthStatus>(
            await fetch("/api/auth/status", { cache: "no-store", headers }),
            i18n.t("shell:couldNotCheckVaultAccess"),
          );
          if (generation !== get().authGeneration) return;
          const previous = get().auth;
          const changed =
            previous &&
            (previous.username !== auth.username ||
              previous.authenticated !== auth.authenticated ||
              previous.requireSignIn !== auth.requireSignIn ||
              previous.setupRequired !== auth.setupRequired);
          set({
            auth,
            authLoading: false,
            authError: "",
            ...(changed ? { authGeneration: generation + 1 } : {}),
          });
        } catch {
          if (generation === get().authGeneration)
            set({
              authLoading: false,
              authError: i18n.t("shell:couldNotCheckVaultAccess"),
            });
        }
      })().finally(() => {
        checking = null;
        if (generation !== get().authGeneration && get().authLoading) void checkAccess();
      });
      return checking;
    };
    return {
      auth: null,
      authLoading: true,
      authError: "",
      refreshGeneration: 0,
      token: "",
      authGeneration: 0,
      setToken: (token) => {
        // Cookie-only transitions also dispose every sensitive Apollo scope.
        set({
          token,
          auth: null,
          authLoading: true,
          authError: "",
          authGeneration: get().authGeneration + 1,
        });
      },
      authHeaders: (): Record<string, string> => {
        const { token } = get();
        return token ? { authorization: `Bearer ${token}` } : {};
      },
      refresh: async () => {
        // A status read already in flight may predate a just-saved preference.
        // Finish it first, then fetch server truth after the mutation.
        if (checking) await checking;
        await checkAccess();
        set({ refreshGeneration: get().refreshGeneration + 1 });
      },
      checkServer: checkAccess,
      api: async (path, options) => {
        const { authHeaders, notify, refresh } = get();
        try {
          if (path.split("?")[0] === "/api/state" || path.startsWith("/api/changes"))
            throw new PublicError(i18n.t("shell:legacySnapshotRequestsAreDisabled"));
          const response = await fetch(path, {
            ...options,
            headers: {
              ...(options.body instanceof FormData ? {} : { "content-type": "application/json" }),
              ...authHeaders(),
              ...options.headers,
            },
          });
          const result = (await response.json().catch(() => ({}))) as { error?: string };
          if (!response.ok) throw new PublicError(translateServerError(result));
          await refresh();
          return result;
        } catch (error) {
          const message = publicErrorMessage(error, i18n.t("shell:requestFailed"));
          notify(message, "error");
          await refresh();
          throw new PublicError(message, { cause: error });
        }
      },
      toasts: [],
      notify: (message, tone = "ok", action) => {
        const id = Date.now() + Math.random();
        set((s) => ({ toasts: [...s.toasts.slice(-2), { id, message, tone, action }] }));
        setTimeout(() => get().dismissToast(id), action ? 5000 : 3600);
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((toast) => toast.id !== id) })),

      // A small direct-entry link works in HTTP and paintwarden://app alike.
      // Navigation itself remains unchanged; no persisted screen preference.
      tab:
        typeof window !== "undefined" &&
        ["#paints", "#paint-tools", "#settings"].includes(window.location.hash)
          ? (window.location.hash.slice(1) as Tab)
          : "dashboard",
      go: (tab) => {
        set({ tab });
        window.scrollTo({ top: 0 });
      },
      selectedId: null,
      openMini: (id) => set({ selectedId: id }),
      closeMini: () => set({ selectedId: null }),
      miniatureFilter: "ALL",
      setMiniatureFilter: (miniatureFilter) => set({ miniatureFilter }),
      paintFilter: "OWNED",
      setPaintFilter: (paintFilter) => set({ paintFilter }),
      paintSearch: "",
      setPaintSearch: (paintSearch) => set({ paintSearch }),
      pluginsOpen: false,
      openPlugins: () => set({ pluginsOpen: true }),
      closePlugins: () => set({ pluginsOpen: false }),

      ...overrides,
    };
  });
}

export type VaultStoreApi = ReturnType<typeof createVaultStore>;

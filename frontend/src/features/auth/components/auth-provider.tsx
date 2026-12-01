import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";

import { authKeys } from "@/features/auth/api/auth-queries";
import type {
  AuthUser,
  LoginPayload,
  PasswordChangePayload,
  ProfileUpdatePayload,
  RegisterPayload,
} from "@/features/auth/types";
import { clearUserLocalState } from "@/features/auth/utils/clear-user-state";
import { clearDocDrafts, hasDocDrafts } from "@/features/docs/utils/doc-drafts";
import { discardAllSessions, flushAllSessions } from "@/features/docs/utils/open-sessions";
import { t } from "@/i18n";
import { ApiError, apiClient, setCsrfToken, setUnauthorizedHandler } from "@/lib/api-client";
import { confirmDiscardChanges } from "@/lib/unsaved-changes";

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  /** The session check failed for a reason other than 401 (network error, 5xx). */
  sessionCheckFailed: boolean;
  retrySessionCheck: () => void;
  login: (payload: LoginPayload) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (payload: ProfileUpdatePayload) => Promise<AuthUser>;
  changePassword: (payload: PasswordChangePayload) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const meQuery = useQuery({
    queryKey: authKeys.me,
    queryFn: async () => {
      try {
        return await apiClient.me();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    // 401 resolves to null above. Retry network errors and 5xx a few times so a backend that is
    // still starting does not leave the first load on the error screen.
    retry: (failureCount, error) =>
      failureCount < 3 && !(error instanceof ApiError && error.status < 500),
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
    staleTime: 60_000,
  });
  const refetchMe = meQuery.refetch;

  const resetWorkspace = useCallback(() => {
    queryClient.clear();
    clearUserLocalState(window.localStorage);
    setCsrfToken(null);
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      resetWorkspace();
      window.location.assign("/login");
    });
    return () => setUnauthorizedHandler(null);
  }, [resetWorkspace]);

  const finishAuth = useCallback(
    async (user: AuthUser, csrfToken: string) => {
      await queryClient.cancelQueries();
      clearUserLocalState(window.localStorage);
      // Someone else's unsaved edits. This user's own ones may be from an expired session.
      clearDocDrafts(user.id);
      setCsrfToken(csrfToken);
      queryClient.setQueryData(authKeys.me, user);
      window.location.assign("/today");
    },
    [queryClient],
  );

  const login = useCallback(
    async (payload: LoginPayload) => {
      const body = await apiClient.login(payload);
      await finishAuth(body.user, body.csrf_token);
    },
    [finishAuth],
  );

  const register = useCallback(
    async (payload: RegisterPayload) => {
      const body = await apiClient.register(payload);
      await finishAuth(body.user, body.csrf_token);
    },
    [finishAuth],
  );

  const logout = useCallback(async () => {
    if (!confirmDiscardChanges()) return;
    // Logging out deletes unsaved edits from this browser, so save them first, or ask.
    const allSaved = (await flushAllSessions()) && !hasDocDrafts();
    if (!allSaved && !window.confirm(t("docs.logoutUnsaved"))) return;
    discardAllSessions();
    clearDocDrafts();
    try {
      await apiClient.logout();
    } finally {
      await queryClient.cancelQueries();
      resetWorkspace();
      window.location.assign("/login");
    }
  }, [queryClient, resetWorkspace]);

  const updateProfile = useCallback(
    async (payload: ProfileUpdatePayload) => {
      const user = await apiClient.updateProfile(payload);
      queryClient.setQueryData(authKeys.me, user);
      // Names and login IDs also show up in board members and assignees.
      void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] !== authKeys.me[0] });
      return user;
    },
    [queryClient],
  );

  const changePassword = useCallback(async (payload: PasswordChangePayload) => {
    await apiClient.changePassword(payload);
  }, []);

  const value = useMemo(
    () => ({
      user: meQuery.data ?? null,
      isLoading: meQuery.isLoading,
      sessionCheckFailed: meQuery.isError && meQuery.data === undefined,
      retrySessionCheck: () => void refetchMe(),
      login,
      register,
      logout,
      updateProfile,
      changePassword,
    }),
    [changePassword, login, logout, meQuery.data, meQuery.isError, meQuery.isLoading, refetchMe, register, updateProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}

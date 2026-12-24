import {
  PublicClientApplication,
  type Configuration,
  type IPublicClientApplication,
} from "@azure/msal-browser";
import { MsalProvider, useMsal } from "@azure/msal-react";
import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";

interface AuthContextValue {
  ready: boolean;
  configured: boolean;
  accountName: string;
  roles: readonly string[];
  getAccessToken: () => Promise<string>;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function createMsalConfiguration(): Configuration | undefined {
  const tenantId = import.meta.env["VITE_ENTRA_TENANT_ID"];
  const clientId = import.meta.env["VITE_ENTRA_CLIENT_ID"];
  if (!tenantId || !clientId || tenantId === "your-tenant-id" || clientId === "your-client-id") {
    return undefined;
  }
  return {
    auth: {
      clientId,
      authority: `https://login.microsoftonline.com/${tenantId}`,
      redirectUri: window.location.origin,
    },
    cache: {
      cacheLocation: "sessionStorage",
      storeAuthStateInCookie: false,
    },
  };
}

const msalConfiguration = createMsalConfiguration();
const msalInstance: IPublicClientApplication | undefined = msalConfiguration
  ? new PublicClientApplication(msalConfiguration)
  : undefined;

function useAuthValue(): AuthContextValue {
  const { instance, accounts, inProgress } = useMsal();
  const account = accounts[0];
  const configured = Boolean(msalConfiguration && msalInstance);
  const roleClaim = account?.idTokenClaims?.["roles"];
  const roles = useMemo(
    () =>
      Array.isArray(roleClaim)
        ? roleClaim.filter((role): role is string => typeof role === "string")
        : [],
    [roleClaim],
  );
  const scope = import.meta.env["VITE_ENTRA_API_SCOPE"];

  const getAccessToken = useCallback(async () => {
    if (!account || !scope) {
      throw new Error("Connectez-vous avec Microsoft Entra ID avant de continuer.");
    }
    const result = await instance.acquireTokenSilent({ account, scopes: [scope] });
    return result.accessToken;
  }, [account, instance, scope]);

  const value = useMemo<AuthContextValue>(
    () => ({
      ready: configured && inProgress === "none",
      configured,
      accountName: account?.name ?? "",
      roles,
      getAccessToken,
      signIn: async () => {
        await instance.loginRedirect();
      },
      signOut: async () => {
        await instance.logoutRedirect(account ? { account } : {});
      },
    }),
    [account, configured, getAccessToken, inProgress, instance, roles],
  );
  return value;
}

function AuthBridge({ children }: { children: ReactNode }) {
  const auth = useAuthValue();
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

export function AuthenticationProvider({ children }: { children: ReactNode }) {
  if (!msalInstance) {
    return <AuthContext.Provider value={unconfiguredAuth}>{children}</AuthContext.Provider>;
  }
  return (
    <MsalProvider instance={msalInstance}>
      <AuthBridge>{children}</AuthBridge>
    </MsalProvider>
  );
}

const unconfiguredAuth: AuthContextValue = {
  ready: false,
  configured: false,
  accountName: "",
  roles: [],
  getAccessToken: async () => {
    throw new Error("Configurez les paramètres Microsoft Entra ID dans le fichier .env local.");
  },
  signIn: async () => {
    throw new Error("Configurez les paramètres Microsoft Entra ID dans le fichier .env local.");
  },
  signOut: async () => undefined,
};

export function useAuth(): AuthContextValue {
  const auth = useContext(AuthContext);
  if (!auth) {
    throw new Error("Le contexte d’authentification est absent.");
  }
  return auth;
}

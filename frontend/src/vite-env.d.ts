/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string;
  readonly VITE_TENANT_USER_POOL_ID: string;
  readonly VITE_TENANT_USER_POOL_CLIENT_ID: string;
  readonly VITE_LANDLORD_USER_POOL_ID: string;
  readonly VITE_LANDLORD_USER_POOL_CLIENT_ID: string;
  /** "true" only in local/run.sh's UAT harness — unset in every real deployment. See lib/auth.ts. */
  readonly VITE_LOCAL_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SKY_CASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __SKY__?: import('./sky').SkyHook;
}

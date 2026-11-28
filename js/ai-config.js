/**
 * GenCode® — permanent AI engine configuration.
 * AI_PROXY_URL: address of the Cloudflare Worker (worker/gencode-ai.js), e.g. "https://gencode-ai.<konto>.workers.dev".
 * Leave empty to keep only the local (offline) analysis.
 */
export const AI_PROXY_URL = 'https://gencode-ai.krzysztofgolacki.workers.dev';

/**
 * OMIM_PROXY_URL: Cloudflare Worker "gencode-omim" (worker/gencode-omim.js) holding the OMIM / NCBI API keys.
 * Until that worker is deployed the app simply skips it (OMIM diseases + inheritance still come from Ensembl/Monarch).
 */
export const OMIM_PROXY_URL = 'https://gencode-omim.krzysztofgolacki.workers.dev';

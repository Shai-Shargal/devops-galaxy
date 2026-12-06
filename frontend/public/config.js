// Runtime configuration, loaded by index.html before the app starts.
//
// This is only the DEFAULT, used by `npm run dev` and by anyone serving dist/ as plain static files:
// no overrides, so the app falls back to its build-time defaults (see src/utils/runtimeConfig.ts).
// The DevOps Galaxy backend replaces this URL with a generated script built from its own
// PUBLIC_API_URL and DATA_SOURCE settings, which is what lets one built image run anywhere.
window.__GALAXY_CONFIG__ = {}

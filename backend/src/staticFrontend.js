/**
 * Serves the built frontend (frontend/dist) from the same Express app as the API, so one process, one port
 * and one origin: no CORS, and the page asks the API with relative URLs.
 *
 * Also owns GET /config.js, the small script that tells the page where the backend is and which data
 * source to use WHEN IT LOADS (see frontend utils/runtimeConfig.ts). That is what lets one built image run
 * anywhere with no rebuild: the settings are the container's, not the build's.
 */

import express from 'express'
import { existsSync } from 'node:fs'
import path from 'node:path'

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60

/**
 * The config script. JSON is not automatically safe inside a script: "</script>" would end it, and
 * U+2028/U+2029 end a line in older engines. The values are validated at startup already; this is the
 * second lock on the door.
 */
export function buildConfigScript({ publicApiUrl, dataSource }) {
  const json = JSON.stringify({ apiUrl: publicApiUrl, ...(dataSource && { dataSource }) })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  return `window.__GALAXY_CONFIG__ = ${json};\n`
}

export function createStaticFrontend({ dir, publicApiUrl = '', dataSource = null }) {
  const root = path.resolve(dir)
  if (!existsSync(path.join(root, 'index.html'))) {
    throw new Error(
      `STATIC_DIR "${root}" has no index.html. Build the frontend (npm run build in frontend/) or unset STATIC_DIR.`
    )
  }

  const assetsDir = path.join(root, 'assets') + path.sep
  const configScript = buildConfigScript({ publicApiUrl, dataSource })
  const router = express.Router()

  // Before express.static, so it wins over the build-time default config.js that sits in the directory
  router.get('/config.js', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.type('js').send(configScript)
  })

  router.use(
    express.static(root, {
      dotfiles: 'ignore', // 404, never a leak
      redirect: false, // a directory is a 404, not a redirect to a listing-less URL
      cacheControl: false, // set per file below
      setHeaders(res, filePath) {
        // Vite hashes asset file names (index-4eed71c5.js), so a changed file has a new URL: cache for good.
        // Everything else (index.html above all) must be revalidated, or a new deploy would not show.
        res.set(
          'Cache-Control',
          filePath.startsWith(assetsDir) ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : 'no-cache'
        )
      }
    })
  )

  return router
}

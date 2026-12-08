/**
 * A system that sends its headers and half of the answer, then nothing more. The request timeout fires
 * while the BODY is being read, and that is the same ordinary upstream failure as no answer at all: a
 * warning once, not an "unexpected error" with a stack every cycle. Real adapters over real HTTP.
 */

import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { createGitlabAdapter } from '../src/adapters/gitlabAdapter.js'
import { createJenkinsAdapter } from '../src/adapters/jenkinsAdapter.js'
import { makeService } from './helpers.js'

const TIMEOUT_MS = 200

const SYSTEMS = [
  { dataSource: 'github', label: 'GitHub', dataSourceId: 'acme/api', start: '{"workflow_runs":[',
    adapter: (url) => createGithubAdapter({ apiUrl: url, token: 't', timeoutMs: TIMEOUT_MS }) },
  { dataSource: 'gitlab', label: 'GitLab', dataSourceId: 'acme/api', start: '[{"id":1,',
    adapter: (url) => createGitlabAdapter({ apiUrl: url, token: 't', timeoutMs: TIMEOUT_MS }) },
  { dataSource: 'jenkins', label: 'Jenkins', dataSourceId: 'api', start: '{"builds":[',
    adapter: (url) => createJenkinsAdapter({ url, timeoutMs: TIMEOUT_MS }) }
]

let server

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

describe('an answer that stalls halfway', () => {
  for (const { dataSource, label, dataSourceId, start, adapter } of SYSTEMS) {
    test(`${label}: is a timeout, warned about once, not logged as a bug`, async () => {
      server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write(start)
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

      const logged = { warn: [], error: [] }
      const logger = {
        log() {},
        info() {},
        warn: (...args) => logged.warn.push(args.join(' ')),
        error: (...args) => logged.error.push(args.join(' '))
      }
      const aggregator = createPipelineAggregator({
        registry: createServiceRegistry([makeService({ id: 'slow', dataSource, dataSourceId })]),
        adapters: createAdapterRegistry([adapter(`http://127.0.0.1:${server.address().port}`)]),
        logger
      })

      await aggregator.refreshAll()
      await aggregator.refreshAll()

      assert.deepEqual(logged.error, [], 'a slow upstream is not a bug')
      assert.equal(aggregator.view('slow').error.message, `${label} request failed: timed out after ${TIMEOUT_MS}ms`)
      const aboutIt = logged.warn.filter((line) => line.includes('"slow" cannot be refreshed'))
      assert.equal(aboutIt.length, 1, 'said once, not every cycle')
    })
  }
})

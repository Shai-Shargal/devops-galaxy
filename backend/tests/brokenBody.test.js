/**
 * A system that sends its headers and half of the answer, then either nothing more or a dropped
 * connection. Both happen while the BODY is being read, and both are ordinary upstream failures: a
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
import { createConditionalGet } from '../src/adapters/conditionalGet.js'
import { AdapterError } from '../src/errors.js'
import { makeService } from './helpers.js'

const BREAKS = [
  { how: 'stalls halfway', timeoutMs: 200, after: () => {},
    expected: 'timed out after 200ms' },
  // A long timeout, so that only the drop can end the request
  { how: 'is dropped halfway', timeoutMs: 5_000, after: (res) => setTimeout(() => res.socket.destroy(), 20),
    expected: 'the answer could not be read to the end (connection dropped?)' }
]

const SYSTEMS = [
  { dataSource: 'github', label: 'GitHub', dataSourceId: 'acme/api', start: '{"workflow_runs":[',
    adapter: (url, timeoutMs) => createGithubAdapter({ apiUrl: url, token: 't', timeoutMs }) },
  { dataSource: 'gitlab', label: 'GitLab', dataSourceId: 'acme/api', start: '[{"id":1,',
    adapter: (url, timeoutMs) => createGitlabAdapter({ apiUrl: url, token: 't', timeoutMs }) },
  { dataSource: 'jenkins', label: 'Jenkins', dataSourceId: 'api', start: '{"builds":[',
    adapter: (url, timeoutMs) => createJenkinsAdapter({ url, timeoutMs }) }
]

describe('an answer that breaks off', () => {
  let server

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  for (const { dataSource, label, dataSourceId, start, adapter } of SYSTEMS) {
    for (const { how, timeoutMs, after, expected } of BREAKS) {
      test(`${label}: an answer that ${how} is warned about once, not logged as a bug`, async () => {
        server = http.createServer((req, res) => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.write(start, () => after(res))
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
          adapters: createAdapterRegistry([adapter(`http://127.0.0.1:${server.address().port}`, timeoutMs)]),
          logger
        })

        await aggregator.refreshAll()
        await aggregator.refreshAll()

        assert.deepEqual(logged.error, [], 'an upstream fault is not a bug')
        assert.equal(aggregator.view('slow').error.message, `${label} request failed: ${expected}`)
        const aboutIt = logged.warn.filter((line) => line.includes('"slow" cannot be refreshed'))
        assert.equal(aboutIt.length, 1, 'said once, not every cycle')
      })
    }
  }
})

describe('other failures while reading an answer', () => {
  test('a mistake in our own reading of it (no network cause) is still a bug, not an upstream failure', async () => {
    const mistake = new TypeError('Body is unusable')
    const { get } = createConditionalGet({
      system: 'GitHub',
      apiUrl: 'http://x',
      headers: {},
      rateHeaderPrefix: 'x-ratelimit',
      errorFor: () => new AdapterError('unused'),
      fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), json: () => Promise.reject(mistake) }),
      timeoutMs: 1_000
    })
    await assert.rejects(get('/y'), (err) => err === mistake)
  })
})

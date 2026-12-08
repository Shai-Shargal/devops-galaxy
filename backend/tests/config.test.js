import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig, isLoopbackHost, refreshIntervalFor } from '../src/config.js'

describe('loadConfig', () => {
  test('defaults for an empty environment', () => {
    const c = loadConfig({})
    assert.equal(c.port, 3000)
    assert.equal(c.githubToken, null)
    assert.equal(c.githubApiUrl, 'https://api.github.com')
    assert.deepEqual(c.corsOrigins, ['http://localhost:5173'])
    assert.equal(c.nodeEnv, 'development')
    assert.equal(c.servicesFiles.length, 1)
    assert.match(c.servicesFiles[0], /data\/services\.json$/)
  })

  test('listens on the loopback interface only by default (the API has no authentication)', () => {
    assert.equal(loadConfig({}).host, '127.0.0.1')
  })

  test('HOST can open the server to other machines, e.g. 0.0.0.0 inside a container', () => {
    assert.equal(loadConfig({ HOST: '0.0.0.0' }).host, '0.0.0.0')
    assert.equal(loadConfig({ HOST: ' ::1 ' }).host, '::1')
  })

  test('a blank HOST falls back to loopback rather than binding to every interface', () => {
    for (const HOST of ['', '   ']) assert.equal(loadConfig({ HOST }).host, '127.0.0.1', JSON.stringify(HOST))
  })

  test('polls every 5 minutes without a token (60 requests/hour budget)', () => {
    assert.equal(loadConfig({}).refreshIntervalMs, 300_000)
  })

  test('polls every 30 seconds with a token', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN: 'tok' }).refreshIntervalMs, 30_000)
  })

  test('an explicit REFRESH_INTERVAL wins either way', () => {
    assert.equal(loadConfig({ REFRESH_INTERVAL: '10000' }).refreshIntervalMs, 10_000)
    assert.equal(loadConfig({ GITHUB_TOKEN: 'tok', REFRESH_INTERVAL: '60000' }).refreshIntervalMs, 60_000)
  })

  test('treats a blank token as no token and trims it', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN: '   ' }).githubToken, null)
    assert.equal(loadConfig({ GITHUB_TOKEN: ' tok ' }).githubToken, 'tok')
  })

  test('strips trailing slashes from the API URL', () => {
    assert.equal(loadConfig({ GITHUB_API_URL: 'https://ghe.test/api/v3//' }).githubApiUrl, 'https://ghe.test/api/v3')
  })

  test('SERVICES_FILE can list several files, in order, ignoring spaces and blanks', () => {
    const c = loadConfig({ SERVICES_FILE: 'data/services.json, data/services.local.json ,' })
    assert.deepEqual(c.servicesFiles, ['data/services.json', 'data/services.local.json'])
  })

  test('a single SERVICES_FILE still works', () => {
    assert.deepEqual(loadConfig({ SERVICES_FILE: '/etc/galaxy/services.json' }).servicesFiles, [
      '/etc/galaxy/services.json'
    ])
  })

  test('a blank or comma-only SERVICES_FILE falls back to the default file', () => {
    for (const SERVICES_FILE of ['', '   ', ' , ,']) {
      const c = loadConfig({ SERVICES_FILE })
      assert.equal(c.servicesFiles.length, 1, JSON.stringify(SERVICES_FILE))
      assert.match(c.servicesFiles[0], /data\/services\.json$/)
    }
  })

  test('parses comma-separated CORS origins', () => {
    const c = loadConfig({ CORS_ORIGINS: 'http://a.test, http://b.test ,' })
    assert.deepEqual(c.corsOrigins, ['http://a.test', 'http://b.test'])
  })

  test('rejects invalid PORT and REFRESH_INTERVAL values', () => {
    assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/)
    assert.throws(() => loadConfig({ PORT: '70000' }), /PORT/)
    assert.throws(() => loadConfig({ REFRESH_INTERVAL: '50' }), /REFRESH_INTERVAL/)
    assert.throws(() => loadConfig({ REFRESH_INTERVAL: 'soon' }), /REFRESH_INTERVAL/)
  })
})

describe('serving the frontend and the runtime config', () => {
  test('by default there is no static directory: the backend is an API only, as in development', () => {
    assert.equal(loadConfig({}).staticDir, null)
  })

  test('STATIC_DIR turns serving on; blank means off', () => {
    assert.equal(loadConfig({ STATIC_DIR: ' /app/frontend/dist ' }).staticDir, '/app/frontend/dist')
    for (const STATIC_DIR of ['', '   ']) assert.equal(loadConfig({ STATIC_DIR }).staticDir, null)
  })

  test('PUBLIC_API_URL defaults to "" (the page\'s own origin) and accepts a URL or a path prefix', () => {
    assert.equal(loadConfig({}).publicApiUrl, '')
    assert.equal(loadConfig({ PUBLIC_API_URL: 'https://api.example.com/' }).publicApiUrl, 'https://api.example.com')
    assert.equal(loadConfig({ PUBLIC_API_URL: '/galaxy/' }).publicApiUrl, '/galaxy')
    assert.equal(loadConfig({ PUBLIC_API_URL: '  ' }).publicApiUrl, '')
  })

  test('PUBLIC_API_URL rejects anything that would become a broken or hostile base URL, at startup', () => {
    for (const PUBLIC_API_URL of ['localhost:3000', '//evil.test', 'javascript:alert(1)', 'ftp://x.test', 'http://a b.test', '"; alert(1); "']) {
      assert.throws(() => loadConfig({ PUBLIC_API_URL }), /PUBLIC_API_URL/, PUBLIC_API_URL)
    }
  })

  test('DATA_SOURCE is unset, real or mock (mock lets the container run as a demo without a token)', () => {
    assert.equal(loadConfig({}).dataSource, null)
    assert.equal(loadConfig({ DATA_SOURCE: '' }).dataSource, null)
    assert.equal(loadConfig({ DATA_SOURCE: 'mock' }).dataSource, 'mock')
    assert.equal(loadConfig({ DATA_SOURCE: ' real ' }).dataSource, 'real')
    assert.throws(() => loadConfig({ DATA_SOURCE: 'demo' }), /DATA_SOURCE/)
  })
})

describe('GITHUB_TOKEN_FILE (Docker secrets keep the token out of the environment)', () => {
  const files = (map) => (file) => {
    if (!(file in map)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' })
    return map[file]
  }
  const SECRET = 'ghp_SECRET_FROM_A_FILE_0123456789'

  test('the token is read from the file, without the trailing newline editors add', () => {
    const c = loadConfig({ GITHUB_TOKEN_FILE: '/run/secrets/github_token' }, { readFile: files({ '/run/secrets/github_token': `${SECRET}\n` }) })
    assert.equal(c.githubToken, SECRET)
    assert.equal(c.tokenSource, 'file')
  })

  test('the file wins over GITHUB_TOKEN when both are set (the usual _FILE convention)', () => {
    const c = loadConfig({ GITHUB_TOKEN: 'from-env', GITHUB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': SECRET }) })
    assert.equal(c.githubToken, SECRET)
    assert.equal(c.tokenSource, 'file')
  })

  test('GITHUB_TOKEN alone still works, and says where it came from; no token says null', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN: 'tok' }).tokenSource, 'env')
    assert.equal(loadConfig({}).tokenSource, null)
  })

  test('a blank GITHUB_TOKEN_FILE is the same as unset (and the file is never read)', () => {
    const c = loadConfig({ GITHUB_TOKEN: 'tok', GITHUB_TOKEN_FILE: '  ' }, { readFile: () => assert.fail('must not read') })
    assert.equal(c.githubToken, 'tok')
    assert.equal(c.tokenSource, 'env')
  })

  test('the default refresh interval follows the token that came from the file (30 s, not 5 minutes)', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': SECRET }) }).refreshIntervalMs, 30_000)
  })

  test('a missing or unreadable file stops the start, naming the setting and path', () => {
    assert.throws(() => loadConfig({ GITHUB_TOKEN_FILE: '/nope' }, { readFile: files({}) }), (err) => {
      assert.match(err.message, /GITHUB_TOKEN_FILE/)
      assert.match(err.message, /\/nope/)
      return true
    })
  })

  test('an empty file stops the start rather than silently running without a token', () => {
    for (const content of ['', '  \n']) {
      assert.throws(() => loadConfig({ GITHUB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': content }) }), /GITHUB_TOKEN_FILE.*empty/i)
    }
  })

  test('a file that holds more than one word is rejected, and the error never contains its content', () => {
    const content = `${SECRET} and some notes`
    assert.throws(() => loadConfig({ GITHUB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': content }) }), (err) => {
      assert.match(err.message, /GITHUB_TOKEN_FILE/)
      assert.ok(!err.message.includes(SECRET), 'the secret must not leak into an error')
      assert.ok(!err.message.includes('notes'))
      return true
    })
  })
})

describe('isLoopbackHost', () => {
  test('recognises the addresses that only this machine can reach', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', '::1', 'localhost', 'LOCALHOST']) assert.equal(isLoopbackHost(host), true, host)
  })

  test('treats every other address, including the "all interfaces" ones, as exposed', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.1', 'example.com', '127.evil.com']) assert.equal(isLoopbackHost(host), false, host)
  })
})

describe('STUCK_AFTER_MINUTES', () => {
  test('defaults to 60 minutes', () => {
    assert.equal(loadConfig({}).stuckAfterMs, 60 * 60_000)
    assert.equal(loadConfig({ STUCK_AFTER_MINUTES: '' }).stuckAfterMs, 60 * 60_000)
  })

  test('is read in minutes and held in milliseconds', () => {
    assert.equal(loadConfig({ STUCK_AFTER_MINUTES: '15' }).stuckAfterMs, 15 * 60_000)
  })

  test('accepts the bounds, 5 minutes to 7 days', () => {
    assert.equal(loadConfig({ STUCK_AFTER_MINUTES: '5' }).stuckAfterMs, 5 * 60_000)
    assert.equal(loadConfig({ STUCK_AFTER_MINUTES: '10080' }).stuckAfterMs, 10_080 * 60_000)
  })

  test('rejects anything else, naming the setting', () => {
    for (const bad of ['4', '10081', '0', '-5', '1.5', 'soon']) {
      assert.throws(() => loadConfig({ STUCK_AFTER_MINUTES: bad }), /STUCK_AFTER_MINUTES/, bad)
    }
  })
})

describe('GitLab settings', () => {
  const SECRET = 'glpat-FAKE_FOR_TESTS'
  const files = (map) => (file) => {
    if (!(file in map)) throw Object.assign(new Error('nope'), { code: 'ENOENT' })
    return map[file]
  }

  test('no token and gitlab.com by default', () => {
    const c = loadConfig({})
    assert.equal(c.gitlabToken, null)
    assert.equal(c.gitlabTokenSource, null)
    assert.equal(c.gitlabApiUrl, 'https://gitlab.com/api/v4')
    assert.equal(c.gitlabWebUrl, 'https://gitlab.com')
  })

  test('GITLAB_TOKEN is read, and GITLAB_TOKEN_FILE wins over it', () => {
    assert.equal(loadConfig({ GITLAB_TOKEN: ' t ' }).gitlabToken, 't')
    const c = loadConfig({ GITLAB_TOKEN: 'from-env', GITLAB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': `${SECRET}\n` }) })
    assert.equal(c.gitlabToken, SECRET)
    assert.equal(c.gitlabTokenSource, 'file')
  })

  test('an unusable token file stops the start, naming the GitLab setting and never the content', () => {
    for (const [content, pattern] of [['', /GITLAB_TOKEN_FILE "\/s" is empty/], [`${SECRET} two`, /GITLAB_TOKEN_FILE "\/s" must contain just the token/]]) {
      assert.throws(
        () => loadConfig({ GITLAB_TOKEN_FILE: '/s' }, { readFile: files({ '/s': content }) }),
        (err) => pattern.test(err.message) && !err.message.includes(SECRET)
      )
    }
    assert.throws(() => loadConfig({ GITLAB_TOKEN_FILE: '/missing' }, { readFile: files({}) }), /GITLAB_TOKEN_FILE "\/missing" could not be read: ENOENT/)
  })

  test('the two tokens are independent', () => {
    const c = loadConfig({ GITHUB_TOKEN: 'gh', GITLAB_TOKEN: 'gl' })
    assert.equal(c.githubToken, 'gh')
    assert.equal(c.gitlabToken, 'gl')
    assert.equal(loadConfig({ GITLAB_TOKEN: 'gl' }).githubToken, null)
  })

  test('a self-hosted API URL loses its trailing slashes, and repository links follow it', () => {
    const c = loadConfig({ GITLAB_API_URL: 'https://git.example.com/gitlab/api/v4//' })
    assert.equal(c.gitlabApiUrl, 'https://git.example.com/gitlab/api/v4')
    assert.equal(c.gitlabWebUrl, 'https://git.example.com/gitlab')
  })

  test('refuses an API URL that is not http(s), or that carries a user or password (it would be served to browsers)', () => {
    for (const url of ['git.example.com/api/v4', 'ftp://x/api/v4', 'https://user:secretpw@git.example.com/api/v4', 'https://x/api/v4?private_token=abc']) {
      assert.throws(
        () => loadConfig({ GITLAB_API_URL: url }),
        (err) => /GITLAB_API_URL/.test(err.message) && !/secretpw|abc/.test(err.message),
        url
      )
    }
  })
})

describe('refreshIntervalFor: the default depends on who is being asked', () => {
  const interval = (env, sources) => refreshIntervalFor(loadConfig(env), sources)

  test('GitHub without a token is slow (60 requests an hour), whatever else is tracked', () => {
    assert.equal(interval({}, ['github']), 300_000)
    assert.equal(interval({ GITLAB_TOKEN: 'gl' }, ['github', 'gitlab']), 300_000)
  })

  test('GitHub with a token, or no GitHub services at all, is the normal 30 s', () => {
    assert.equal(interval({ GITHUB_TOKEN: 'gh' }, ['github', 'gitlab']), 30_000)
    assert.equal(interval({}, ['gitlab']), 30_000)
  })

  test('REFRESH_INTERVAL always wins', () => {
    assert.equal(interval({ REFRESH_INTERVAL: '7000' }, ['gitlab']), 7000)
    assert.equal(interval({ REFRESH_INTERVAL: '7000' }, ['github']), 7000)
  })

  test('with no services it keeps the old default', () => {
    assert.equal(interval({}, []), 300_000)
  })
})

describe('Jenkins settings', () => {
  const SECRET = 'jenkins-api-token-FAKE_FOR_TESTS'
  const files = (map) => (file) => {
    if (!(file in map)) throw Object.assign(new Error('nope'), { code: 'ENOENT' })
    return map[file]
  }
  const base = { JENKINS_URL: 'https://ci.example.com' }

  test('nothing by default: there is no public Jenkins to assume', () => {
    const c = loadConfig({})
    assert.equal(c.jenkinsUrl, null)
    assert.equal(c.jenkinsUser, null)
    assert.equal(c.jenkinsToken, null)
    assert.equal(c.jenkinsTokenSource, null)
  })

  test('JENKINS_URL keeps its path prefix and loses trailing slashes', () => {
    assert.equal(loadConfig({ JENKINS_URL: 'https://example.com/jenkins//' }).jenkinsUrl, 'https://example.com/jenkins')
    assert.equal(loadConfig({ JENKINS_URL: 'http://jenkins:8080' }).jenkinsUrl, 'http://jenkins:8080')
  })

  test('user and token are read, and JENKINS_TOKEN_FILE wins', () => {
    const c = loadConfig({ ...base, JENKINS_USER: ' ci-reader ', JENKINS_TOKEN: ' t ' })
    assert.equal(c.jenkinsUser, 'ci-reader')
    assert.equal(c.jenkinsToken, 't')
    assert.equal(c.jenkinsTokenSource, 'env')
    const f = loadConfig(
      { ...base, JENKINS_USER: 'u', JENKINS_TOKEN: 'from-env', JENKINS_TOKEN_FILE: '/s' },
      { readFile: files({ '/s': `${SECRET}\n` }) }
    )
    assert.equal(f.jenkinsToken, SECRET)
    assert.equal(f.jenkinsTokenSource, 'file')
  })

  test('an unusable token file stops the start, naming the setting and never the content', () => {
    assert.throws(
      () => loadConfig({ ...base, JENKINS_USER: 'u', JENKINS_TOKEN_FILE: '/s' }, { readFile: files({ '/s': `${SECRET} two` }) }),
      (err) => /JENKINS_TOKEN_FILE "\/s" must contain just the token/.test(err.message) && !err.message.includes(SECRET)
    )
  })

  test('a user without a token, or a token without a user, stops the start (it would silently go anonymous)', () => {
    assert.throws(() => loadConfig({ ...base, JENKINS_USER: 'u' }), /JENKINS_TOKEN/)
    assert.throws(
      () => loadConfig({ ...base, JENKINS_TOKEN: SECRET }),
      (err) => /JENKINS_USER/.test(err.message) && !err.message.includes(SECRET)
    )
  })

  test('refuses a URL that is not http(s), or that carries a user or password, without echoing it', () => {
    // a password without a user name is still a password
    for (const url of ['ci.example.com', 'ftp://x', 'https://user:secretpw@ci.example.com', 'https://:secretpw@ci.example.com', 'https://x/?token=abc', 'https://x/#abc']) {
      assert.throws(
        () => loadConfig({ JENKINS_URL: url }),
        (err) => /JENKINS_URL/.test(err.message) && !/secretpw|abc/.test(err.message),
        url
      )
    }
  })

  test('Jenkins alone refreshes at the normal 30 s', () => {
    assert.equal(refreshIntervalFor(loadConfig(base), ['jenkins']), 30_000)
  })
})

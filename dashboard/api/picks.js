import { mergePicks, persistenceMode, samePicks, sanitizePicks, seasonOf, stablePicks } from './picksCore.js'
import { alignPicks, loadPickContext } from '../src/pickAlignment.js'

const OWNER = process.env.PICKS_GITHUB_OWNER || 'aronoffnick'
const REPO = process.env.PICKS_GITHUB_REPO || 'nick-nfl-dashboard'
// Picks live on their own branch. dashboard/vercel.json turns off deployments
// for it, so a pick sync never uses the Hobby plan's 100 deploys a day. The
// game-day workflow copies the file into main when it commits real data.
export const PICKS_BRANCH = 'data-sync'
const BRANCH = process.env.PICKS_GITHUB_BRANCH || PICKS_BRANCH
const BASE_BRANCH = 'main'

function filePath(season) {
  return `dashboard/src/data/picks-${seasonOf(season) || 2026}.json`
}

function token() {
  return process.env.PICKS_GITHUB_TOKEN || process.env.GITHUB_TOKEN || ''
}

async function github(path, options = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token()}`,
      'User-Agent': 'nick-nfl-dashboard',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    },
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GitHub responded ${response.status}`)
  return response.json()
}

let branchReady = false

// Create the picks branch from main the first time it is needed.
async function ensureBranch() {
  if (branchReady || BRANCH === BASE_BRANCH) return
  const ref = await github(`/repos/${OWNER}/${REPO}/git/ref/heads/${encodeURIComponent(BRANCH)}`)
  if (!ref) {
    const base = await github(`/repos/${OWNER}/${REPO}/git/ref/heads/${encodeURIComponent(BASE_BRANCH)}`)
    if (!base?.object?.sha) throw new Error('GitHub responded 404 for main')
    try {
      await github(`/repos/${OWNER}/${REPO}/git/refs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: base.object.sha }),
      })
    } catch (error) {
      // 422 means another request created it first.
      if (!String(error.message || '').includes('422')) throw error
    }
  }
  branchReady = true
}

async function readPicks(season) {
  await ensureBranch()
  const payload = await github(`/repos/${OWNER}/${REPO}/contents/${filePath(season)}?ref=${encodeURIComponent(BRANCH)}`)
  if (!payload?.content) return { picks: { season: seasonOf(season) || 2026, props: [], board: [], moneylines: [] }, sha: payload?.sha || null }
  try {
    const json = JSON.parse(Buffer.from(String(payload.content).replace(/\n/g, ''), 'base64').toString('utf8'))
    return { picks: json, sha: payload.sha }
  } catch {
    return { picks: { season: seasonOf(season) || 2026, props: [], board: [], moneylines: [] }, sha: payload.sha }
  }
}

function alignWritten(current, incoming) {
  let context = null
  try {
    context = loadPickContext()
  } catch {
    context = null
  }
  const merged = mergePicks(current, incoming, {
    kickoffOf: id => context?.kickoffs?.get(String(id)) || null,
  })
  if (!context) return merged
  try {
    return alignPicks(merged, context).picks
  } catch {
    return merged
  }
}

async function writePicks(season, picks, sha) {
  const body = {
    message: 'Sync pick tracker results [skip ci]',
    content: Buffer.from(`${JSON.stringify(stablePicks(picks), null, 2)}\n`, 'utf8').toString('base64'),
    branch: BRANCH,
  }
  if (sha) body.sha = sha
  return github(`/repos/${OWNER}/${REPO}/contents/${filePath(season)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body
  if (typeof req.body === 'string' && req.body) return JSON.parse(req.body)
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const text = Buffer.concat(chunks.map(chunk => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))).toString('utf8')
  if (text.length > 200000) {
    const error = new Error('too-large')
    error.code = 'too-large'
    throw error
  }
  return text ? JSON.parse(text) : {}
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const season = seasonOf(req.query?.season) || 2026
      if (persistenceMode(process.env) !== 'github') {
        res.status(200).json({
          ok: true,
          persisted: false,
          reason: 'PICKS_GITHUB_TOKEN is not set on the Vercel project, so picks stayed in this browser only.',
          picks: { season, props: [], board: [], moneylines: [] },
        })
        return
      }
      const current = await readPicks(season)
      res.status(200).json({ ok: true, persisted: true, picks: current.picks })
      return
    }
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, persisted: false, reason: 'Use GET or POST.' })
      return
    }
    const incoming = sanitizePicks(await readBody(req))
    if (persistenceMode(process.env) !== 'github') {
      res.status(200).json({
        ok: true,
        persisted: false,
        reason: 'PICKS_GITHUB_TOKEN is not set on the Vercel project, so picks stayed in this browser only.',
      })
      return
    }
    let current = await readPicks(incoming.season)
    let merged = alignWritten(current.picks, incoming)
    if (samePicks(current.picks, merged)) {
      res.status(200).json({ ok: true, persisted: true, unchanged: true })
      return
    }
    try {
      await writePicks(incoming.season, merged, current.sha)
    } catch (error) {
      if (!String(error.message || '').includes('409')) throw error
      current = await readPicks(incoming.season)
      merged = alignWritten(current.picks, incoming)
      if (!samePicks(current.picks, merged)) await writePicks(incoming.season, merged, current.sha)
    }
    res.status(200).json({ ok: true, persisted: true, unchanged: false })
  } catch (error) {
    const reason = error?.code === 'too-large'
      ? 'Pick payload is too large.'
      : 'Picks could not be saved to the repo. They remain in this browser.'
    res.status(200).json({ ok: false, persisted: false, reason })
  }
}

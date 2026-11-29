import { runRefresh } from '../refreshCron.js'

function header(req, name) {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] || '' : value || ''
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ ok: false, dispatched: false, reason: 'Use GET or POST.' })
    return
  }
  const result = await runRefresh({ authorization: header(req, 'authorization') })
  res.status(result.status).json(result.body)
}

// Gaussian-copula hit chance. The pipeline writes the same pairwise table on
// game.corr. An empty table, or legs from different games, stays the product of p.

export function correlatedHit(legs, corr, sims = 20000) {
  const n = legs.length
  if (n < 2) return legs[0]?.p ?? null
  const R = legs.map((a, i) => legs.map((b, j) => i === j ? 1 : (corr[`${a.id}|${b.id}`] ?? corr[`${b.id}|${a.id}`] ?? 0)))
  if (R.every((row, i) => row.every((v, j) => i === j || v === 0))) return legs.reduce((p, leg) => p * leg.p, 1)
  const L = factor(R)
  if (!L) return null
  const cut = legs.map(leg => invNorm(1 - leg.p))
  let seed = 12345, spare = null
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed + 0.5) / 2147483648 }
  const gauss = () => {
    if (spare != null) { const s = spare; spare = null; return s }
    const u = rand(), v = rand(), r = Math.sqrt(-2 * Math.log(u))
    spare = r * Math.sin(2 * Math.PI * v); return r * Math.cos(2 * Math.PI * v)
  }
  let hits = 0
  for (let s = 0; s < sims; s++) {
    const z = Array.from({ length: n }, gauss)
    let ok = true
    for (let i = 0; i < n && ok; i++) {
      let x = 0
      for (let j = 0; j <= i; j++) x += L[i][j] * z[j]
      if (x <= cut[i]) ok = false
    }
    if (ok) hits++
  }
  return hits / sims
}

function cholesky(A) {
  const n = A.length, L = A.map(() => Array(n).fill(0))
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let sum = A[i][j]
    for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k]
    if (i === j) {
      if (sum <= 1e-12) return null
      L[i][i] = Math.sqrt(sum)
    } else {
      const pivot = L[j][j]
      if (pivot === 0) return null
      L[i][j] = sum / pivot
    }
  }
  return L
}

// Same rescue as pipeline/correlation.py `_factor`: shrink off-diagonals until
// the matrix factors, up to eight tries. A matrix that never factors is null.
function factor(matrix) {
  const current = matrix.map(row => row.slice())
  for (let attempt = 0; attempt < 8; attempt++) {
    const lower = cholesky(current)
    if (lower) return lower
    for (let i = 0; i < current.length; i++) {
      for (let j = 0; j < current.length; j++) {
        if (i !== j) current[i][j] *= 0.5
      }
    }
  }
  return null
}

// Acklam's inverse normal CDF approximation.
function invNorm(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const q0 = Math.min(Math.max(p, 1e-12), 1 - 1e-12)
  if (q0 < 0.02425) { const q = Math.sqrt(-2 * Math.log(q0)); return (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1) }
  if (q0 > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - q0)); return -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1) }
  const q = q0 - 0.5, r = q * q
  return (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q / (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1)
}

function legProbability(leg) {
  const value = Number(leg?.p ?? leg?.confidence)
  return Number.isFinite(value) ? value : 0
}

/**
 * Hit probability used to rank a parlay.
 * Same-game legs with a non-empty corr table use the copula. An empty table,
 * one leg, or legs that name more than one gameId use the product of p.
 */
export function rankingProbability(legs, corr) {
  const model = (legs || []).map(leg => ({
    id: leg?.corrId || leg?.id,
    p: legProbability(leg),
    gameId: leg?.gameId,
  }))
  if (!model.length) return 0
  const independent = model.reduce((product, leg) => product * leg.p, 1)
  if (model.length < 2) return independent
  const games = new Set(model.map(leg => leg.gameId).filter(id => id != null && id !== ''))
  if (games.size > 1) return independent
  if (!corr || typeof corr !== 'object' || !Object.keys(corr).length) return independent
  const adjusted = correlatedHit(model, corr)
  if (!Number.isFinite(adjusted)) return independent
  // The copula cannot put the joint above the least likely leg. The pipeline clamps the same way.
  return Math.min(adjusted, ...model.map(leg => leg.p))
}

export function independentProduct(legs) {
  return (legs || []).reduce((product, leg) => product * legProbability(leg), legs?.length ? 1 : 0)
}

import { useMemo } from 'react'
import { buildAccuracyReport, rateText, shareText } from '../data/calibrationReport.js'
import { fileForWeek, weeksOnDisk } from '../data/weekFiles.js'

function record(row) {
  const pushes = row.pushes ? `–${row.pushes}` : ''
  return `${row.wins}–${row.losses}${pushes} (n=${row.n}, decided hit rate ${rateText(row.wins, row.losses)})`
}

export default function AccuracyCalibration({ finals, weekFilesTick }) {
  const report = useMemo(() => {
    void weekFilesTick
    const calibrations = weeksOnDisk('calibration')
      .map(week => fileForWeek('calibration', week))
      .filter(file => file.matched && file.data)
      .map(file => file.data)
    const boards = weeksOnDisk('board')
      .map(week => fileForWeek('board', week))
      .filter(file => file.matched && file.data)
      .map(file => file.data)
    return buildAccuracyReport({ calibrations, boards, finals })
  }, [finals, weekFilesTick])
  const loading = weeksOnDisk('calibration').length > 0 && report.winners.length === 0 && report.touchdowns.length === 0
  return <section className="accuracy-report" aria-label="Accuracy and calibration">
    <p className="eyebrow">FROZEN RESULTS</p>
    <h2>Accuracy and calibration</h2>
    <p>These counts come from the calibration files, the locked board files, and final scores already in the repo. A small sample cannot establish calibration.</p>
    {loading ? <p>Loading saved grades…</p> : null}
    <h3>Winner probabilities</h3>
    {report.winners.length ? <ul>
      {report.winners.map(row => <li key={row.week}>Week {row.week} saved winners in calibration-wk{row.week}.json: {record(row)}. That file stores the straight-up result of the saved pick. It does not store a market-alone probability.</li>)}
    </ul> : <p>No saved-winner rows in the calibration files.</p>}
    <p>Combined saved-winner sample: n={report.winnerN}, with {report.winnerDecided} decided games. Calibration cannot be established from that sample.</p>
    {report.boardGrades.length ? report.boardGrades.map(row => <p key={row.week}>
      Week {row.week} frozen board versus final scores (n={row.n}): blended winner model {row.blend.wins}–{row.blend.losses}{row.blend.pushes ? `–${row.blend.pushes}` : ''}, Brier {row.brierBlend ?? '—'}.
      Market alone, using the frozen DraftKings home spread converted on the same 12.5-point scale, went {row.market.wins}–{row.market.losses}{row.market.pushes ? `–${row.market.pushes}` : ''}, Brier {row.brierMarket ?? '—'}.
      Both Brier scores use each model’s home-win probability against the final home result. n={row.n} cannot establish calibration.
    </p>) : <p>No finished week in the repo has both a frozen board file and a final score for every game, so there is no blended-versus-market probability comparison yet.</p>}
    <p>board-wk12.json is not in the repo, so Week 12 has a saved-winner record and no market-alone comparison. An open week is left out until every game on its board has a final score.</p>
    <h3>Player legs</h3>
    {report.touchdowns.length ? <ul>
      {report.touchdowns.map(row => <li key={`td-${row.week}`}>Week {row.week} anytime touchdown model: predicted {shareText(row.predictedRate)} versus actual {shareText(row.actualRate)} on n={row.n} players (Brier {row.brier}). This is the Poisson touchdown board, not the parlay card’s season hit rate.</li>)}
    </ul> : <p>No graded touchdown probabilities in the calibration files.</p>}
    <p>Tracked prop picks in those calibration files: n={report.propN}. {report.propN === 0 ? 'Calibration cannot be established for tracked player props from that sample.' : 'That sample is the tracked props the pipeline graded, not a complete parlay card.'}</p>
    <ul>
      {report.flyers.map(row => <li key={`fly-${row.week}`}>{row.final ? `Week ${row.week} priced Flyers: ${row.hits} hit, ${row.misses} miss (n=${row.n}).` : `Week ${row.week} priced Flyers: n=${row.n} graded, ${row.pending} still pending.`} {row.n < 20 ? 'Calibration cannot be established from that sample.' : ''} These rows are Flyers, not gated parlay legs.</li>)}
    </ul>
    <h3>Complete parlay cards</h3>
    <p>{report.parlayCardsGraded} graded out-of-sample cards so far. The parlay archives store frozen legs and do not store a card result. Calibration cannot be established from that sample.</p>
    {report.mismatchNote ? <p>Mismatch cutoff file: {report.mismatchNote} That note counts priced-leg calls used to tune a cutoff. It does not publish a hit rate, and it is not a complete-card record.</p> : null}
  </section>
}

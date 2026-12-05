// Flyer Safe and Breakout lines. gameBoard.js re-exports this so the bet
// generator can filter on the same themes without loading the week files.
export const THRESHOLDS = {
  QB: [
    { key: 'passYds', title: 'Pass yards', usage: 'passAtt', group: ['passing'], safe: 260, breakout: 300 },
    { key: 'passTD', title: 'Pass TDs', usage: 'passAtt', group: ['passing'], safe: 2, breakout: 3 },
    { key: 'rushYds', title: 'Rush yards', usage: 'carries', group: ['rushing'], safe: 20, breakout: 35 },
    { key: 'rushTD', title: 'TDs (rushing)', usage: 'carries', group: ['rushing'], safe: 1, breakout: 2 },
  ],
  RB: [
    { key: 'rushYds', title: 'Rush yards', usage: 'carries', group: ['rushing'], safe: 80, breakout: 100 },
    { key: 'rec', title: 'Receptions', usage: 'targets', group: ['receiving'], safe: 4, breakout: 6 },
    { key: 'recYds', title: 'Receiving yards', usage: 'targets', group: ['receiving'], safe: 20, breakout: 40 },
    { key: 'totalTD', title: 'TDs (rush + receiving)', usage: 'carries', group: ['rushing', 'receiving'], safe: 1, breakout: 2 },
  ],
  WR: [
    { key: 'rec', title: 'Receptions', usage: 'targets', group: ['receiving'], safe: 6, breakout: 8 },
    { key: 'recYds', title: 'Receiving yards', usage: 'targets', group: ['receiving'], safe: 80, breakout: 100 },
    { key: 'totalTD', title: 'TDs (rush + receiving)', usage: 'targets', group: ['rushing', 'receiving'], safe: 1, breakout: 2 },
  ],
  TE: [
    { key: 'rec', title: 'Receptions', usage: 'targets', group: ['receiving'], safe: 4, breakout: 6 },
    { key: 'recYds', title: 'Receiving yards', usage: 'targets', group: ['receiving'], safe: 40, breakout: 60 },
    { key: 'totalTD', title: 'TDs (rush + receiving)', usage: 'targets', group: ['rushing', 'receiving'], safe: 1, breakout: 2 },
  ],
}

// Parlay, board, and ranking call sites keep this path. The check itself lives in
// src/availability.js so every surface uses the same three-source merge.
export {
  REMOVED_WORDING,
  abbrKeys,
  normName,
  teamFeed,
  classifyStatus,
  classifyPlayerFields,
  availabilityBook,
  resolveAvailability,
  isOutPlayer,
  availabilityTag,
  playerIsOut,
  decorateProjection,
  personFrom,
  dropOutLegs,
  dropOutPlayers,
  removedLabel,
  repriceCard,
  applyOutToGame,
  stripTouchdownGame,
  tagTouchdownGame,
} from '../availability.js'

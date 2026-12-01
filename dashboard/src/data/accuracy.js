import { fileForWeek, weeksOnDisk } from './weekFiles.js'
import { accuracyLines, pickFeedbackLine } from './accuracyLines.js'

export function latestCalibration() {
  const weeks = weeksOnDisk('calibration')
  if (!weeks.length) return null
  return fileForWeek('calibration', weeks[weeks.length - 1]).data
}

export function calibrationBefore(week) {
  const weeks = weeksOnDisk('calibration').filter(value => value < Number(week)).reverse()
  for (const value of weeks) {
    const report = fileForWeek('calibration', value).data
    // A partial scoreboard can be displayed, but it is not enough evidence to
    // tune a future week. Keep the last completed report as the active input.
    if (report && report.partial !== true) return report
  }
  return null
}

export { accuracyLines, pickFeedbackLine }

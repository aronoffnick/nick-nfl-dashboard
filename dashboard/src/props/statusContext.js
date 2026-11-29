import { createContext, useContext } from 'react'

export const StatusContext = createContext(null)
export const AvailabilityContext = createContext(null)

export function useStatus() {
  return useContext(StatusContext)
}

export function useAvailability() {
  return useContext(AvailabilityContext)
}

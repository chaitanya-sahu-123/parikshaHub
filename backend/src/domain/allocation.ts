import type { Allocation, AllocationCentre, ApplicationRow } from '../types/models.js'

export function chooseAllocation(application: ApplicationRow, centres: AllocationCentre[]): Allocation | null {
  if (application.payment_status !== 'success') return null
  if (application.accommodation_required && !application.document_verified) return null

  const preferredCities = [
    application.preferred_city,
    application.second_preferred_city,
    application.third_preferred_city,
  ].filter((city): city is string => Boolean(city?.trim()))

  for (const preferredCity of preferredCities) {
    const matchingCentres = centres
      .filter((centre) => centre.city.trim().toLowerCase() === preferredCity.trim().toLowerCase())
      .filter((centre) => !application.accommodation_required || centre.accessible)
      .filter((centre) => centre.allocated < centre.capacity)
      .sort((left, right) => left.name.localeCompare(right.name))

    for (const centre of matchingCentres) {
      const shift = centre.shifts
        .filter((slot) => slot.booked < slot.capacity)
        .sort((left, right) => left.exam_day - right.exam_day || left.start_time.localeCompare(right.start_time))[0]
      if (shift) return { centreId: centre.id, shiftId: shift.id }
    }
  }
  return null
}

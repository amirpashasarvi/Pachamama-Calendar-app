import { Room } from '@/types';

/** A room stays on the calendar through lastCalendarYear. No year means it always shows. */
export function roomShownInYear(room: Pick<Room, 'lastCalendarYear'>, year: number): boolean {
  const last = Number(room.lastCalendarYear);
  if (!Number.isFinite(last) || last <= 0) return true;
  return year <= last;
}

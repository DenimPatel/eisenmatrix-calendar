import { useEffect, useRef, useState } from 'react';
import { formatISODate } from '@/lib/date';

// Live local YYYY-MM-DD (#131).
export function useTodayKey(): string {
  const [today, setToday] = useState(() => formatISODate(new Date()));
  const todayRef = useRef(today);
  useEffect(() => {
    const check = () => {
      const next = formatISODate(new Date());
      if (next !== todayRef.current) {
        todayRef.current = next;
        setToday(next);
      }
    };
    check();
    const id = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today;
}

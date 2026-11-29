import { useCallback, useEffect, useState } from 'react';
import { localMonthCode } from '../domain/projectionPeriod';

export function useLocalProjectionMonth() {
  const [currentMonthCode, setCurrentMonthCode] = useState(localMonthCode);
  const refreshCurrentMonth = useCallback(() => setCurrentMonthCode(localMonthCode()), []);

  useEffect(() => {
    const timer = window.setInterval(refreshCurrentMonth, 30_000);
    window.addEventListener('focus', refreshCurrentMonth);
    window.addEventListener('pageshow', refreshCurrentMonth);
    document.addEventListener('visibilitychange', refreshCurrentMonth);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshCurrentMonth);
      window.removeEventListener('pageshow', refreshCurrentMonth);
      document.removeEventListener('visibilitychange', refreshCurrentMonth);
    };
  }, [refreshCurrentMonth]);

  return { currentMonthCode, refreshCurrentMonth };
}

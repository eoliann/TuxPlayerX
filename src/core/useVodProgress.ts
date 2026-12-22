import { useEffect, useState } from 'react';
import { loadProgress, progressEvent } from './vodProgress';

export function useVodProgress() {
  const [progress, setProgress] = useState(loadProgress);
  useEffect(() => {
    const refresh = () => setProgress(loadProgress());
    window.addEventListener(progressEvent, refresh);
    return () => window.removeEventListener(progressEvent, refresh);
  }, []);
  return progress;
}

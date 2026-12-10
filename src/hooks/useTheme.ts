import { useEffect, useRef } from 'react';
import { settingsRepo } from '@/db/repository';
import { useUiStore } from '@/store/useUiStore';
import { DEFAULT_SETTINGS, normalizeTextSize, type AppSettings } from '@/types';
import { reportBootFailure, DATABASE_UNAVAILABLE_MESSAGE } from '@/lib/bootFailure';

export function useTheme() {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const textSize = useUiStore((s) => s.textSize);
  const setTextSize = useUiStore((s) => s.setTextSize);
  const loaded = useRef(false);

  useEffect(() => {
    void settingsRepo
      .get<AppSettings>('app', DEFAULT_SETTINGS)
      .then((settings) => {
        loaded.current = true;
        setTheme(settings.theme ?? 'system');
        setTextSize(normalizeTextSize(settings.textSize));
      })
      .catch((error: unknown) => {
        reportBootFailure(DATABASE_UNAVAILABLE_MESSAGE, error);
      });
  }, [setTheme, setTextSize]);

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      root.classList.toggle('dark', dark);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  // Mirrors the theme cold-load pattern: the attribute is what index.css keys
  // the root font-size (112.5%/125%) off, so a stored preference scales on load.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.textSize = normalizeTextSize(textSize);
  }, [textSize]);

  useEffect(() => {
    if (!loaded.current) return;
    void settingsRepo.merge<AppSettings>('app', { theme }, DEFAULT_SETTINGS).catch((error) => {
      reportBootFailure(DATABASE_UNAVAILABLE_MESSAGE, error);
    });
  }, [theme]);

  useEffect(() => {
    if (!loaded.current) return;
    void settingsRepo.merge<AppSettings>('app', { textSize }, DEFAULT_SETTINGS).catch((error) => {
      reportBootFailure(DATABASE_UNAVAILABLE_MESSAGE, error);
    });
  }, [textSize]);
}

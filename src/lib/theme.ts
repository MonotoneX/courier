import { useEffect, useState } from "react";
import type { AppSettings } from "@/types/courier";

export function resolveIsDark(theme: AppSettings["theme"]): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

/**
 * Reactively resolves whether the UI is currently in dark mode,
 * tracking OS `prefers-color-scheme` changes when `theme === "system"`.
 */
export function useIsDarkTheme(theme: AppSettings["theme"]): boolean {
  const [systemDark, setSystemDark] = useState<boolean>(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true,
  );

  useEffect(() => {
    if (theme !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  if (theme === "dark") return true;
  if (theme === "light") return false;
  return systemDark;
}

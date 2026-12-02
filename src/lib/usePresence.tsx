import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

const ModalPresenceContext = createContext<{ isExiting: boolean }>({ isExiting: false });

export function useModalPresence() {
  return useContext(ModalPresenceContext);
}

export function ModalPresence({
  open,
  duration = 180,
  children,
}: {
  open: boolean;
  duration?: number;
  children: ReactNode;
}) {
  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const timeoutMs = reduceMotion ? 0 : duration;

  const [mounted, setMounted] = useState(open);
  const [exiting, setExiting] = useState(false);
  const cachedChildren = useRef<ReactNode>(null);

  if (open) {
    cachedChildren.current = children;
  }

  useEffect(() => {
    if (open) {
      setMounted(true);
      setExiting(false);
    } else if (mounted) {
      setExiting(true);
      const timer = window.setTimeout(() => {
        setMounted(false);
        setExiting(false);
        cachedChildren.current = null;
      }, timeoutMs);
      return () => window.clearTimeout(timer);
    }
  }, [open, mounted, timeoutMs]);

  if (!mounted) return null;

  return (
    <ModalPresenceContext.Provider value={{ isExiting: exiting }}>
      {open ? children : cachedChildren.current}
    </ModalPresenceContext.Provider>
  );
}

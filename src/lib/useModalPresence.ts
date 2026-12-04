import { createContext, useContext } from "react";

export const ModalPresenceContext = createContext<{ isExiting: boolean }>({ isExiting: false });

export function useModalPresence() {
  return useContext(ModalPresenceContext);
}

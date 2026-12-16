/// <reference types="vite/client" />
import type { DuanjuBridge } from "../../shared/duanju-ipc";

declare global {
  interface Window {
    muxi: DuanjuBridge;
  }
}

export {};

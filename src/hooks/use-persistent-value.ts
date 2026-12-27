"use client";
import { useSyncExternalStore } from "react";
import { readStorage, writeStorage } from "@/lib/storage";

const sessionValues = new Map<string, string>();
const changeEvent = "brza-preference-change";
function subscribe(callback: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key) sessionValues.delete(event.key);
    else sessionValues.clear();
    callback();
  }
  window.addEventListener(changeEvent, callback);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(changeEvent, callback); window.removeEventListener("storage", onStorage); };
}
export function usePersistentValue(key: string, fallback: string) {
  const value = useSyncExternalStore(subscribe, () => sessionValues.get(key) ?? readStorage(key) ?? fallback, () => fallback);
  function update(next: string) {
    sessionValues.set(key, next);
    writeStorage(key, next);
    window.dispatchEvent(new Event(changeEvent));
  }
  return [value, update] as const;
}

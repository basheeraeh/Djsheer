// Thin persistence layer over IndexedDB (idb-keyval).
import { createStore, get, set, del } from 'idb-keyval';

const store = createStore('djsheer', 'kv');

export const idbGet = <T>(key: string) => get<T>(key, store);
export const idbSet = (key: string, value: unknown) => set(key, value, store);
export const idbDel = (key: string) => del(key, store);

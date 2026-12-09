import catalog from "./catalog.json";

type Parameter = { name: string; location: string; required: boolean; kind: string; options?: (number | string | boolean)[]; description?: string };
export type Endpoint = { path: string; method: string; title: string; params: Parameter[]; batch?: { field: string; max: number } };
/** Snapshot of all explicit FREE operations in MadeOnSol OpenAPI v1.20.0, checked against the docs table. */
export const endpoints: Endpoint[] = catalog;
export const endpointId = (e: Endpoint) => `${e.method} ${e.path}`;

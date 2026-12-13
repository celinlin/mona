// The browser build of DuckDB-WASM, imported by explicit path so the bundler never pulls the Node build.
declare module "@duckdb/duckdb-wasm/dist/duckdb-browser.mjs" {
  export * from "@duckdb/duckdb-wasm";
}

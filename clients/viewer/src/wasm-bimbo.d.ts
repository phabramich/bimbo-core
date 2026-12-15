declare module '*/wasm-pkg/bimbo_wasm' {
  export class WasmResponse {
    readonly status: number;
    readonly content_type: string;
    readonly is_binary: boolean;
    readonly text: string | undefined;
    readonly bytes: Uint8Array | undefined;
    readonly mutated_doc_id: string | undefined;
    readonly new_revision: number | undefined;
    readonly invalidated_ids_json: string;
    free(): void;
  }

  export class BimboWasmApp {
    constructor();
    load_bundle(bundle_json: string): string;
    export_bundle(title?: string, active_doc_id?: string): string;
    request(method: string, url: string, body: Uint8Array): WasmResponse;
    free(): void;
  }

  export default function initWasm(
    moduleOrPath?:
      | { module_or_path: Uint8Array | ArrayBuffer | WebAssembly.Module | Response | string | URL }
      | Uint8Array
      | ArrayBuffer
      | WebAssembly.Module,
  ): Promise<unknown>;
}

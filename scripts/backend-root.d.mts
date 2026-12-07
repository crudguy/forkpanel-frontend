/** scripts/backend-root.mjs 的类型声明：让 .ts 单测能被 vue-tsc 检查地 import 它。 */
export declare const BACKEND_SENTINELS: string[]
export declare const BACKEND_CANDIDATES: string[]
export declare function backendRoot(): string
export declare function backendFile(rel: string): string
export declare function backendRootOrExit(label: string): string

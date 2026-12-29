/**
 * 单一跨进程契约统一出口（Main / Preload / Renderer 共用）。
 * 按领域拆分为 ./ipc/{common-types,series-types,mashup-types,schemas,bridge}.ts。
 */
export * from "./ipc-channels";
export * from "./studio-presets";
export * from "./ipc/common-types";
export * from "./ipc/series-types";
export * from "./ipc/mashup-types";
export * from "./ipc/schemas";
export * from "./ipc/bridge";
export * from "./ui-error";

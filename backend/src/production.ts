/** Starts the API in production mode on any operating system. */
process.env.NODE_ENV = "production";
await import("./server.js");
export {};

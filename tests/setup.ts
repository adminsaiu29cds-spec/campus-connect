import type { TestProject } from "vitest/node";
import { create, removeOwn } from "./database.js";
declare module "vitest" { export interface ProvidedContext { url: string } }
export default async function setup(project: TestProject) {
  const name = process.env.TEST_RUN_NAME!;
  project.provide("url", await create(name));
  return () => removeOwn(name);
}

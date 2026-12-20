// One PostgreSQL container for the whole browser run. Chromium drops requests in flight with
// ERR_NETWORK_CHANGED when Docker adds or removes a network interface, so the container starts
// before any browser and stops after the last one.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

export interface TestPostgres {
  readonly containerId: string;
  readonly port: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    postgres: TestPostgres;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function resolveFixedBinary(name: string): string {
  const dirs = [join(homedir(), ".cargo", "bin"), "/usr/local/bin", "/usr/bin", "/bin"];
  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw Error(`Required binary not found in fixed system paths: ${name}`);
}

function docker(...args: string[]): string {
  return execFileSync(resolveFixedBinary("docker"), args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function waitUntilReady(containerId: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      docker("exec", containerId, "pg_isready", "-h", "127.0.0.1", "-U", "postgres");
      return;
    } catch {
      await sleep(250);
    }
  }
  throw Error("Timed out waiting for PostgreSQL 16 test container.");
}

/** Creates an empty database so test files stay isolated from each other. */
export function createTestDatabase({ containerId, port }: TestPostgres): string {
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  docker("exec", containerId, "createdb", "-h", "127.0.0.1", "-U", "postgres", name);
  return `postgres://postgres:postgres@127.0.0.1:${port}/${name}`;
}

export default async function setup(project: TestProject): Promise<() => void> {
  const containerId = docker(
    "run",
    "-d",
    "--rm",
    "-e",
    "POSTGRES_PASSWORD=postgres",
    "-p",
    "127.0.0.1::5432",
    "postgres:16-alpine"
  );
  const stop = () => void docker("rm", "-f", containerId);
  try {
    await waitUntilReady(containerId);
    const port = docker("port", containerId, "5432/tcp").split("\n")[0].split(":").pop();
    if (!port) throw Error("Could not resolve mapped PostgreSQL port.");
    project.provide("postgres", { containerId, port });
  } catch (err) {
    stop();
    throw err;
  }
  return stop;
}

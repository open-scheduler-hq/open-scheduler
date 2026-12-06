/**
 * The service-mode project's global setup: the Spring Boot example's compose file, built and started on the ports
 * playwright.service.config.ts picked, under a project name of its own; the teardown it returns removes it, data and
 * all.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXAMPLE_DIR = fileURLToPath(new URL('../../examples/spring-boot/', import.meta.url));
const PROJECT = 'os-e2e-service';

function compose(...args: string[]): void {
  execFileSync('docker', ['compose', '-p', PROJECT, ...args], {
    cwd: EXAMPLE_DIR,
    env: {
      ...process.env,
      APP_PORT: process.env.OS_SVC_APP_PORT,
      ENGINE_PORT: process.env.OS_SVC_ENGINE_PORT,
    },
    stdio: 'inherit',
    timeout: 25 * 60_000, // two cold image builds
  });
}

export default function setup(): () => void {
  // A run that died may have left its containers and data: a booking of its own would then collide.
  compose('down', '-v', '--remove-orphans');
  try {
    compose('up', '-d', '--build', '--wait');
  } catch (error) {
    try {
      compose('logs', '--no-color');
    } finally {
      compose('down', '-v', '--remove-orphans');
    }
    throw error;
  }
  return () => compose('down', '-v', '--remove-orphans');
}

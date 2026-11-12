import { maskSecret, fingerprintSecret } from '../redact.js';

let colorEnabled = !process.env.NO_COLOR && Boolean(process.stdout.isTTY);

export function setColorEnabled(enabled: boolean): void {
  colorEnabled = enabled;
}

export function bold(text: string): string {
  return colorEnabled ? `\x1b[1m${text}\x1b[0m` : text;
}

export function green(text: string): string {
  return colorEnabled ? `\x1b[32m${text}\x1b[0m` : text;
}

export function yellow(text: string): string {
  return colorEnabled ? `\x1b[33m${text}\x1b[0m` : text;
}

export function red(text: string): string {
  return colorEnabled ? `\x1b[31m${text}\x1b[0m` : text;
}

export function cyan(text: string): string {
  return colorEnabled ? `\x1b[36m${text}\x1b[0m` : text;
}

export function gray(text: string): string {
  return colorEnabled ? `\x1b[90m${text}\x1b[0m` : text;
}

export { maskSecret, fingerprintSecret };

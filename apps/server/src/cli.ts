import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFilePath, pluginTargetDefault } from './paths.js';
import { getOrCreateToken } from './token.js';
import { stampPlugin } from './setup.js';
import { exitCodeFor } from './config/errors.js';
import { runConfigSubcommand } from './cli/config.js';
import { runDoctorCommand } from './cli/doctor.js';
import { setColorEnabled } from './cli/output.js';

export interface CliOptions {
  configPath?: string;
  quiet: boolean;
  noColor: boolean;
}

export function parseCliArgs(rawArgs: string[]): {
  command?: string;
  subArgs: string[];
  options: CliOptions;
} {
  const options: CliOptions = {
    quiet: false,
    noColor: false
  };
  const filtered: string[] = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === '--quiet') {
      options.quiet = true;
    } else if (arg === '--no-color') {
      options.noColor = true;
    } else if (arg === '--config') {
      options.configPath = rawArgs[++i];
    } else if (arg.startsWith('--config=')) {
      options.configPath = arg.slice('--config='.length);
    } else {
      filtered.push(arg);
    }
  }

  const [command, ...subArgs] = filtered;
  return { command, subArgs, options };
}

export function runSetupCommand(args: string[]): number {
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return 0;
  }
  const here = fileURLToPath(new URL('../', import.meta.url));
  const bundled = join(here, 'plugin');
  const targetArg = args.find(a => !a.startsWith('-'));
  const target = resolve(targetArg ?? pluginTargetDefault());
  if (!existsSync(join(bundled, 'code.js'))) {
    console.error(`pholly-figma-mcp: bundled plugin not found at ${bundled}.`);
    console.error('Build the package first with: npm run build');
    return 1;
  }
  try {
    stampPlugin(bundled, target, getOrCreateToken());
  } catch (error) {
    console.error(`pholly-figma-mcp: ${error instanceof Error ? error.message : String(error)}`);
    console.error('Build the package first with: npm run build');
    return 1;
  }
  console.log(`Pholly Figma plugin copied to ${target}`);
  console.log(`Import ${join(target, 'manifest.json')} in Figma via Plugins → Development → Import plugin from manifest, then run it.`);
  return 0;
}

export async function runConfigCommand(subArgs: string[], options: CliOptions): Promise<number> {
  return runConfigSubcommand(subArgs, options);
}

export function printHelp(): void {
  console.log(`Usage: pholly-figma-mcp [command] [options]

Commands:
  config init                     Guided interactive or non-interactive provider setup
  config path                     Print absolute config path
  config show [--json] [--remote]  Show effective config
  config set --profile <name>     Set profile fields
  config use <profile>            Switch active profile
  config unset --profile <name>   Unset profile or fields
  config set-key --profile <name>  Set API key via hidden prompt or --stdin
  config unset-key --profile <name> Unset API key
  config migrate-key --profile <name> Migrate plaintext key to secure reference
  config test [--profile <name>]   Test provider configuration
  config models [--profile <name>] List provider models
  setup [target]                  Stamp and export Figma plugin
  doctor [--json]                 Run diagnostics
  serve                           Start bridge server (default)

Options:
  --config <path>                 Custom config file path
  --quiet                         Suppress informational output
  --no-color                      Disable colored output
  --help, -h                      Show help
  --version, -v                   Show version`);
}

export function printVersion(): void {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version ?? '0.0.0');
  } catch {
    console.log('0.0.0');
  }
}

export function isCliCommand(command?: string): boolean {
  if (!command) return false;
  return command === 'config' || command === 'setup' || command === 'doctor' ||
    command === '--help' || command === '-h' || command === '--version' || command === '-v';
}

export async function dispatchCli(argv: string[]): Promise<{ handled: boolean; exitCode: number; options: CliOptions }> {
  const { command, subArgs, options } = parseCliArgs(argv);
  if (options.noColor) {
    setColorEnabled(false);
  }

  if (command === '--help' || command === '-h') {
    printHelp();
    return { handled: true, exitCode: 0, options };
  }

  if (command === '--version' || command === '-v') {
    printVersion();
    return { handled: true, exitCode: 0, options };
  }

  // A help flag anywhere in the subcommand arguments must not run the command.
  if (subArgs.includes('--help') || subArgs.includes('-h')) {
    printHelp();
    return { handled: true, exitCode: 0, options };
  }

  if (command === 'setup') {
    const exitCode = runSetupCommand(subArgs);
    return { handled: true, exitCode, options };
  }

  if (command === 'config') {
    const exitCode = await runConfigCommand(subArgs, options);
    return { handled: true, exitCode, options };
  }

  if (command === 'doctor') {
    const exitCode = await runDoctorCommand(subArgs, options);
    return { handled: true, exitCode, options };
  }

  if (command === 'serve') {
    return { handled: false, exitCode: 0, options };
  }

  if (command && command.startsWith('-')) {
    console.error(`Unknown option: ${command}`);
    printHelp();
    return { handled: true, exitCode: exitCodeFor('USAGE_ERROR'), options };
  }

  if (command) {
    console.error(`Unknown command: ${command}`);
    printHelp();
    return { handled: true, exitCode: exitCodeFor('USAGE_ERROR'), options };
  }

  return { handled: false, exitCode: 0, options };
}

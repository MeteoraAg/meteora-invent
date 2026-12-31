import { commands } from './commands';
import type { Command, Product } from './core/command';
import { createContext, type Context } from './core/context';
import { invalidInput, StudioError } from './core/errors';
import { inputSchema, parseFlags, parseInput, readConfig } from './core/input';
import { printCommands, printHelp, printJson, printText } from './core/output';
import { loadSettings } from './core/settings';

const USAGE = `Usage: pnpm studio <command> [options]

  pnpm studio list [product] [--json]   List the commands
  pnpm studio schema <command>          Print the input of a command as JSON Schema
  pnpm studio <command> --help          Show the options of a command

A command that changes state only simulates its transactions until you add --send.`;

function findCommand(name: string | undefined): Command {
  const command = commands.find((candidate) => candidate.name === name);
  if (!command) {
    throw invalidInput(`Unknown command "${name}". Run "pnpm studio list" to see all commands`);
  }
  return command;
}

function list(args: string[]) {
  const product = args.find((arg) => !arg.startsWith('--')) as Product | undefined;
  const selected = commands.filter((command) => !product || command.product === product);
  if (selected.length === 0) {
    const products = [...new Set(commands.map((command) => command.product))];
    throw invalidInput(`Unknown product "${product}", expected ${products.join(', ')}`);
  }
  if (args.includes('--json')) {
    printJson(
      selected.map(({ name, product, access, summary }) => ({ name, product, access, summary }))
    );
  } else {
    printCommands(selected);
  }
}

async function run(command: Command, args: string[]) {
  const { globals, input: flags } = parseFlags(command, args);
  if (globals.help) {
    printHelp(command);
    return;
  }
  const config = globals.config ? readConfig(globals.config, command) : {};
  const input = parseInput(command, { ...config, ...flags });

  let context: Context | undefined;
  try {
    context = await createContext(loadSettings(globals));
    const result = await command.run(context, input);
    const { network, transactions } = context;
    if (globals.json) {
      printJson({ command: command.name, network, input, result, transactions });
      return;
    }
    const fields = Array.isArray(result) ? { results: result } : (result as object);
    printText({ ...fields, ...(transactions.length ? { transactions } : {}) });
    if (command.access === 'write' && transactions.some(({ status }) => status === 'simulated')) {
      context.log('\nNothing was sent. Add --send to send it.');
    }
  } catch (error) {
    throw withTransactions(error, context);
  }
}

/** A command can fail after some of its transactions landed: the error has to say which ones. */
function withTransactions(error: unknown, context: Context | undefined): StudioError {
  const { code, message, details } =
    error instanceof StudioError
      ? error
      : new StudioError('COMMAND_FAILED', error instanceof Error ? error.message : String(error));
  const transactions = context?.transactions.length ? context.transactions : undefined;
  return new StudioError(code, message, { ...details, transactions });
}

async function main([name, ...args]: string[]) {
  if (!name || name === 'help' || name === '--help') {
    console.log(USAGE);
  } else if (name === 'list') {
    list(args);
  } else if (name === 'schema') {
    const command = findCommand(args[0]);
    printJson({
      name: command.name,
      access: command.access,
      summary: command.summary,
      input: inputSchema(command),
    });
  } else {
    await run(findCommand(name), args);
  }
}

const argv = process.argv.slice(2);
main(argv).catch((error) => {
  const { code, message, details } =
    error instanceof StudioError ? error : new StudioError('COMMAND_FAILED', String(error));
  if (argv.includes('--json')) {
    printJson({ error: { code, message, ...details } });
  } else {
    console.error(`Error: ${message}`);
    if (details?.logs || details?.transactions) {
      printText({ logs: details.logs, transactions: details.transactions });
    }
  }
  process.exitCode = code === 'INVALID_INPUT' ? 2 : 1;
});

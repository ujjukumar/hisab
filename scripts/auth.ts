import { createInterface } from 'node:readline';
import {
  findUserByUsername,
  updateUserPassword,
} from '../lib/auth/store.ts';
import {
  hashPassword,
  passwordSchema,
  usernameSchema,
} from '../lib/auth/password.ts';
import { loadEnv, openDatabase } from '../lib/db/connect.ts';

function parseArgs(argv: string[]) {
  const subcommand = argv[0];
  let username: string | undefined;
  let activate = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--activate') {
      activate = true;
    } else if (arg === '--username') {
      username = argv[++i];
    } else if (arg?.startsWith('--username=')) {
      username = arg.slice('--username='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { subcommand, username, activate };
}

function readLineFromStream(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function readMaskedPassword(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return readLineFromStream('');
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          reject(new Error('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readNonTtyInputs(needUsername: boolean): Promise<{ username?: string; password: string }> {
  const chunks: string[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(String(chunk));
  }
  const lines = chunks.join('').split(/\r?\n/);
  if (needUsername) {
    return { username: lines[0] ?? '', password: lines[1] ?? '' };
  }
  return { password: lines[0] ?? '' };
}

async function main() {
  const { subcommand, username: argUsername, activate } = parseArgs(process.argv.slice(2));
  if (subcommand !== 'reset-password') {
    console.error('Usage: npm run auth:reset-password -- [--username <name>] [--activate]');
    process.exit(1);
  }

  let rawUsername = argUsername;
  let rawPassword: string;

  if (process.stdin.isTTY) {
    if (!rawUsername) {
      rawUsername = await readLineFromStream('Username: ');
    }
    rawPassword = await readMaskedPassword('New password: ');
  } else {
    const inputs = await readNonTtyInputs(!rawUsername);
    if (!rawUsername) rawUsername = inputs.username;
    rawPassword = inputs.password;
  }

  const parsedUser = usernameSchema.safeParse(rawUsername);
  if (!parsedUser.success) {
    console.error(parsedUser.error.issues[0]?.message ?? 'Invalid username.');
    process.exit(1);
  }
  const parsedPassword = passwordSchema.safeParse(rawPassword);
  if (!parsedPassword.success) {
    console.error(parsedPassword.error.issues[0]?.message ?? 'Invalid password.');
    process.exit(1);
  }

  loadEnv();
  const { db, sqlite } = openDatabase();
  try {
    const user = findUserByUsername(db, parsedUser.data);
    if (!user) {
      console.error(`No user found with username "${parsedUser.data}".`);
      process.exit(1);
    }
    const passwordHash = await hashPassword(parsedPassword.data);
    updateUserPassword(db, user.id, passwordHash, { activate });
    console.log(
      `Password updated for "${user.username}". All active sessions have been signed out.${activate ? ' Account activated.' : ''}`,
    );
  } finally {
    sqlite.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Failed to reset password.');
  process.exit(1);
});

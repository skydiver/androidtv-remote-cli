import enquirer from 'enquirer';
import net from 'net';
import { deleteSetting, getSetting, setSetting } from './settings';

const ipv4Pattern = /^(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)){3}$/;
const REMOTE_PORT = 6466;
const CONNECTION_TIMEOUT_MS = 5000;

async function isHostReachable(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();

    const cleanup = () => {
      socket.removeAllListeners();
      socket.destroy();
    };

    socket.setTimeout(CONNECTION_TIMEOUT_MS);

    socket.on('connect', () => {
      cleanup();
      resolve(true);
    });

    socket.on('timeout', () => {
      cleanup();
      resolve(false);
    });

    socket.on('error', () => {
      cleanup();
      resolve(false);
    });

    socket.connect(REMOTE_PORT, host);
  });
}

async function promptForHost(): Promise<string> {
  const { host } = await enquirer.prompt<{ host: string }>([
    {
      type: 'input',
      name: 'host',
      message: 'Enter the Android TV IP Address:',
      validate: (value: string) => {
        const trimmed = value.trim();
        return ipv4Pattern.test(trimmed) || 'Please enter a valid IPv4 address.';
      },
    },
  ]);

  return host.trim();
}

export async function ensureHost(): Promise<string> {
  const existingHost = getSetting<string>('host');

  if (existingHost && existingHost.trim().length > 0) {
    const host = existingHost.trim();
    process.stdout.write(`Checking connection to ${host}... `);

    const reachable = await isHostReachable(host);

    if (reachable) {
      console.log('OK');
      return host;
    }

    console.log('not reachable');
    console.log(`\nAndroid TV at ${host} is not responding.`);
    console.log('The device may be off, or its IP address may have changed.\n');

    const { action } = await enquirer.prompt<{ action: string }>([
      {
        type: 'select',
        name: 'action',
        message: 'What would you like to do?',
        choices: [
          { name: 'retry', message: 'Retry connection' },
          { name: 'new', message: 'Enter a new IP address' },
          { name: 'exit', message: 'Exit' },
        ],
      },
    ]);

    if (action === 'exit') {
      process.exit(0);
    }

    if (action === 'retry') {
      return ensureHost();
    }

    const newHost = await promptForHost();
    setSetting('host', newHost);
    // Clear stored certificate when IP changes - new TV requires new pairing
    deleteSetting('cert');
    return ensureHost();
  }

  console.log('Android TV setup: enter the IP address (Ctrl+C to cancel).');
  const newHost = await promptForHost();
  setSetting('host', newHost);
  return newHost;
}

export function abortSetup(error: unknown): never {
  const message =
    error instanceof Error && error.message ? error.message : 'Setup cancelled by user.';
  console.error(`Android TV Remote setup aborted: ${message}`);
  process.exit(1);
}
